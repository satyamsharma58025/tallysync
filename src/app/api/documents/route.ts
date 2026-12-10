import { and, asc, count, desc, eq, exists, gte, lt, sql } from "drizzle-orm";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns, templates } from "@/db/schema";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { uploadMetadataSchema } from "@/storage/upload-validation";
import { randomUUID } from "node:crypto";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const uploadRoles = ["owner", "admin", "uploader"] as const;
const documentStatuses = [
  "uploaded",
  "queued",
  "processing",
  "needs_template",
  "extracted",
  "needs_review",
  "approved",
  "rejected",
  "failed",
] as const;
const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(documentStatuses).optional(),
  templateId: z.uuid().optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
}).superRefine((query, context) => {
  if (query.from && query.to && query.from > query.to) {
    context.addIssue({
      code: "custom",
      path: ["to"],
      message: "The end date must be on or after the start date.",
    });
  }
});

export async function GET(request: Request) {
  try {
    const actor = await requireRole(...memberRoles);
    const query = listQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return Response.json({ error: "Invalid document list filters." }, { status: 400 });

    const pageSize = query.data.pageSize;
    const { page, total, items, templateOptions } = await withTenant(actor.tenantId, async (tx) => {
      const filters = [eq(documents.tenantId, actor.tenantId)];
      if (query.data.status) filters.push(eq(documents.status, query.data.status));
      const templateId = query.data.templateId;
      if (templateId) {
        filters.push(exists(
          tx.select({ id: extractionRuns.id }).from(extractionRuns)
            .where(and(
              eq(extractionRuns.documentId, documents.id),
              eq(extractionRuns.tenantId, actor.tenantId),
              eq(extractionRuns.templateId, templateId),
            )),
        ));
      }
      if (query.data.from) {
        filters.push(gte(documents.createdAt, new Date(`${query.data.from}T00:00:00.000Z`)));
      }
      if (query.data.to) {
        const toExclusive = new Date(`${query.data.to}T00:00:00.000Z`);
        toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);
        filters.push(lt(documents.createdAt, toExclusive));
      }

      const where = and(...filters);
      const [countRow] = await tx.select({ total: count() }).from(documents).where(where);
      const total = countRow?.total ?? 0;
      const totalPages = Math.ceil(total / query.data.pageSize);
      const page = Math.min(query.data.page, Math.max(totalPages, 1));
      const items = await tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        contentType: sql<string | null>`${documents.metadata}->>'contentType'`,
        parentDocumentId: documents.parentDocumentId,
        pageStart: documents.pageStart,
        pageEnd: documents.pageEnd,
        hasChildren: sql<boolean>`exists (
          select 1 from documents child
          where child.tenant_id = ${actor.tenantId}
            and child.parent_document_id = ${documents.id}
        )`,
        createdAt: documents.createdAt,
        classificationSuggestions: sql<unknown>`coalesce(${documents.metadata}->'classificationSuggestions', '[]'::jsonb)`,
        approvedRunId: sql<string | null>`(
          select ${extractionRuns.id}
          from ${extractionRuns}
          where ${extractionRuns.documentId} = ${documents.id}
            and ${extractionRuns.tenantId} = ${actor.tenantId}
            and ${extractionRuns.status} = 'approved'
          order by ${extractionRuns.createdAt} desc
          limit 1
        )`,
      }).from(documents)
        .where(where)
        .orderBy(desc(documents.createdAt), desc(documents.id))
        .limit(query.data.pageSize)
        .offset((page - 1) * query.data.pageSize);
      const templateOptions = await tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
      }).from(templates)
        .where(eq(templates.status, "active"))
        .orderBy(asc(templates.key), asc(templates.version));
      return { total, page, items, templateOptions };
    });
    return Response.json({
      documents: items,
      templates: templateOptions,
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to list documents.", error);
    return Response.json({ error: "Unable to load documents." }, { status: 500 });
  }
}
export async function POST(request: Request) {
  try {
    const actor = await requireRole(...uploadRoles);
    const parsedBody = await request.json().catch(() => undefined);
    const parsed = uploadMetadataSchema.safeParse(parsedBody);
    if (!parsed.success) {
      return Response.json({ error: "Invalid file details or unsupported file type." }, { status: 400 });
    }

    const [existing] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        name: documents.name,
        createdAt: documents.createdAt,
      }).from(documents)
        .where(eq(documents.sha256, parsed.data.sha256))
        .limit(1),
    );
    if (existing) return Response.json({ duplicate: existing });

    const documentId = randomUUID();
    const storageKey = `${actor.tenantId}/${documentId}`;
    const { client, bucket } = await getObjectStorage();
    const uploadUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: storageKey,
        ContentType: parsed.data.contentType,
      }),
      { expiresIn: 300 },
    );
    return Response.json({ documentId, uploadUrl }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to initialize document upload.", error);
    return Response.json({ error: "Unable to initialize document upload." }, { status: 500 });
  }
}
