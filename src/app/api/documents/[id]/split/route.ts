import { createHash, randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { auditEvents, documents, templates } from "@/db/schema";
import { PdfSplitError, splitPdfByPageRanges } from "@/documents/pdf-split";
import { preprocessDocument } from "@/extraction/preprocess";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";

type RouteContext = { params: Promise<{ id: string }> };

const viewRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const splitRoles = ["owner", "admin", "uploader"] as const;
const splitRequestSchema = z.object({
  ranges: z.array(z.object({
    start: z.number().int().min(1),
    end: z.number().int().min(1),
    templateId: z.uuid().optional(),
    confidence: z.number().min(0).max(1).optional(),
    boundaryReason: z.enum(["template_change", "separator", "page_number_reset"]).optional(),
  }).strict()).min(2).max(100),
}).strict();

function contentType(metadata: unknown) {
  if (typeof metadata !== "object" || metadata === null || !("contentType" in metadata)) return undefined;
  return typeof metadata.contentType === "string" ? metadata.contentType : undefined;
}

async function findDocument(tenantId: string, documentId: string) {
  const [document] = await withTenant(tenantId, (tx) =>
    tx.select({
      id: documents.id,
      name: documents.name,
      storageKey: documents.storageKey,
      sha256: documents.sha256,
      metadata: documents.metadata,
      parentDocumentId: documents.parentDocumentId,
    }).from(documents)
      .where(eq(documents.id, documentId))
      .limit(1),
  );
  return document;
}

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole(...viewRoles);
    const { id } = await params;
    const document = await findDocument(actor.tenantId, id);
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
    if (document.parentDocumentId) {
      return Response.json({ error: "A split child document cannot be split again." }, { status: 409 });
    }
    if (contentType(document.metadata) !== "application/pdf") {
      return Response.json({ error: "Only PDF documents can be split." }, { status: 415 });
    }
    const existingChildren = await withTenant(actor.tenantId, (tx) =>
      tx.select({ id: documents.id }).from(documents)
        .where(and(
          eq(documents.tenantId, actor.tenantId),
          eq(documents.parentDocumentId, document.id),
        ))
        .limit(1),
    );
    if (existingChildren.length) {
      return Response.json({ error: "This PDF has already been split." }, { status: 409 });
    }

    const storage = await getObjectStorage();
    const object = await storage.client.send(new GetObjectCommand({
      Bucket: storage.bucket,
      Key: document.storageKey,
    }));
    if (!object.Body) throw new Error("Stored PDF has no content.");
    const bytes = await object.Body.transformToByteArray();
    if (createHash("sha256").update(bytes).digest("hex") !== document.sha256) {
      throw new Error("Stored PDF checksum does not match.");
    }
    const prepared = await preprocessDocument({ bytes, contentType: "application/pdf" });
    const pageText = new Map<number, string[]>();
    for (const item of prepared.layout) {
      const current = pageText.get(item.page) ?? [];
      current.push(item.text);
      pageText.set(item.page, current);
    }
    const pages = Array.from({ length: prepared.pageCount }, (_, index) => {
      const page = index + 1;
      const text = pageText.get(page)?.join(" ").slice(0, 500) ?? "";
      return { page, text: text || "No embedded text; inspect the page visually." };
    });
    return Response.json({ documentId: document.id, pageCount: prepared.pageCount, pages });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to prepare PDF page ranges.", error);
    return Response.json({ error: "Unable to prepare PDF page ranges." }, { status: 500 });
  }
}

export async function POST(request: Request, { params }: RouteContext) {
  const uploadedKeys: string[] = [];
  let storage: Awaited<ReturnType<typeof getObjectStorage>> | undefined;
  try {
    const actor = await requireRole(...splitRoles);
    const { id } = await params;
    const body = await request.json().catch(() => undefined);
    const parsed = splitRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Provide at least two valid page ranges." }, { status: 400 });
    }
    const document = await findDocument(actor.tenantId, id);
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
    if (document.parentDocumentId) {
      return Response.json({ error: "A split child document cannot be split again." }, { status: 409 });
    }
    if (contentType(document.metadata) !== "application/pdf") {
      return Response.json({ error: "Only PDF documents can be split." }, { status: 415 });
    }

    const assignedTemplateIds = [...new Set(parsed.data.ranges.flatMap((range) =>
      range.templateId ? [range.templateId] : [],
    ))];
    const assignedTemplates = assignedTemplateIds.length
      ? await withTenant(actor.tenantId, (tx) =>
        tx.select({
          id: templates.id,
          version: templates.version,
        }).from(templates).where(and(
          inArray(templates.id, assignedTemplateIds),
          eq(templates.status, "active"),
          or(isNull(templates.tenantId), eq(templates.tenantId, actor.tenantId)),
        )),
      )
      : [];
    if (assignedTemplates.length !== assignedTemplateIds.length) {
      return Response.json({ error: "A selected template is no longer available." }, { status: 400 });
    }

    storage = await getObjectStorage();
    const object = await storage.client.send(new GetObjectCommand({
      Bucket: storage.bucket,
      Key: document.storageKey,
    }));
    if (!object.Body) throw new Error("Stored PDF has no content.");
    const bytes = await object.Body.transformToByteArray();
    if (createHash("sha256").update(bytes).digest("hex") !== document.sha256) {
      throw new Error("Stored PDF checksum does not match.");
    }
    const split = await splitPdfByPageRanges(bytes, parsed.data.ranges);
    const children = split.documents.map((childBytes, index) => {
      const range = parsed.data.ranges[index];
      if (!range) throw new Error("Page range result is incomplete.");
      const childId = randomUUID();
      const sha256 = createHash("sha256").update(childBytes).digest("hex");
      return {
        id: childId,
        tenantId: actor.tenantId,
        parentDocumentId: document.id,
        pageStart: range.start,
        pageEnd: range.end,
        templateId: range.templateId,
        templateVersion: assignedTemplates.find((template) => template.id === range.templateId)?.version,
        boundaryConfidence: range.confidence,
        name: `${document.name} (pages ${range.start}-${range.end})`,
        storageKey: `${actor.tenantId}/${childId}`,
        sha256,
        bytes: childBytes,
      };
    });
    if (new Set(children.map((child) => child.sha256)).size !== children.length) {
      return Response.json({
        error: "Two page ranges produced identical content; combine or adjust the ranges.",
      }, { status: 409 });
    }

    for (const child of children) {
      uploadedKeys.push(child.storageKey);
      await storage.client.send(new PutObjectCommand({
        Bucket: storage.bucket,
        Key: child.storageKey,
        Body: child.bytes,
        ContentType: "application/pdf",
        Metadata: {
          sha256: child.sha256,
          parentdocumentid: document.id,
          pages: `${child.pageStart}-${child.pageEnd}`,
        },
      }));
    }

    const created = await withTenant(actor.tenantId, async (tx) => {
      const [lockedParent] = await tx.select({ id: documents.id })
        .from(documents)
        .where(eq(documents.id, document.id))
        .for("update");
      if (!lockedParent) throw new Error("Document is no longer available.");
      const [existingChild] = await tx.select({ id: documents.id })
        .from(documents)
        .where(eq(documents.parentDocumentId, document.id))
        .limit(1);
      if (existingChild) throw new Error("This PDF has already been split.");

      const rows = await tx.insert(documents).values(children.map((child) => ({
        id: child.id,
        tenantId: child.tenantId,
        parentDocumentId: child.parentDocumentId,
        pageStart: child.pageStart,
        pageEnd: child.pageEnd,
        name: child.name,
        status: "uploaded",
        storageKey: child.storageKey,
        sha256: child.sha256,
        metadata: {
          contentType: "application/pdf",
          parentDocumentId: document.id,
          pageStart: child.pageStart,
          pageEnd: child.pageEnd,
          ...(child.templateId && child.templateVersion
            ? { templateId: child.templateId, templateVersion: child.templateVersion }
            : {}),
        },
      }))).returning({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        parentDocumentId: documents.parentDocumentId,
        pageStart: documents.pageStart,
        pageEnd: documents.pageEnd,
        metadata: documents.metadata,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        action: "document.split",
        entityType: "document",
        entityId: document.id,
        payload: {
          childDocumentIds: rows.map((row) => row.id),
          pageCount: split.pageCount,
          ranges: parsed.data.ranges,
        },
      });
      return rows;
    });
    return Response.json({ parentDocumentId: document.id, children: created }, { status: 201 });
  } catch (error) {
    const cleanupStorage = storage;
    if (uploadedKeys.length && cleanupStorage) {
      const cleanup = await Promise.allSettled(uploadedKeys.map((key) =>
        cleanupStorage.client.send(new DeleteObjectCommand({ Bucket: cleanupStorage.bucket, Key: key })),
      ));
      cleanup.forEach((result, index) => {
        if (result.status === "rejected") {
          console.error(`Unable to remove incomplete split object ${uploadedKeys[index]}.`, result.reason);
        }
      });
    }
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof PdfSplitError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof Error && error.message === "This PDF has already been split.") {
      return Response.json({ error: error.message }, { status: 409 });
    }
    console.error("Unable to split PDF.", error);
    return Response.json({ error: "Unable to split PDF." }, { status: 500 });
  }
}
