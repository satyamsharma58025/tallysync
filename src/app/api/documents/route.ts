import { desc, eq, sql } from "drizzle-orm";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns } from "@/db/schema";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { uploadMetadataSchema } from "@/storage/upload-validation";
import { randomUUID } from "node:crypto";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const uploadRoles = ["owner", "admin", "uploader"] as const;

export async function GET() {
  try {
    const actor = await requireRole(...memberRoles);
    const items = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        createdAt: documents.createdAt,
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
        .orderBy(desc(documents.createdAt))
        .limit(100),
    );
    return Response.json({ documents: items });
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
