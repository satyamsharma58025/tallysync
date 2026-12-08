import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns } from "@/db/schema";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { documentIdSchema } from "@/storage/upload-validation";

const reviewRoles = ["owner", "admin", "reviewer"] as const;
const previewTypes = new Set(["application/pdf", "image/jpeg", "image/png"]);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  try {
    const actor = await requireRole(...reviewRoles);
    const { runId } = await params;
    const parsedId = documentIdSchema.safeParse(runId);
    if (!parsedId.success) return Response.json({ error: "Extraction run not found." }, { status: 404 });

    const [document] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        name: documents.name,
        storageKey: documents.storageKey,
        metadata: documents.metadata,
      }).from(extractionRuns)
        .innerJoin(documents, eq(documents.id, extractionRuns.documentId))
        .where(eq(extractionRuns.id, parsedId.data))
        .limit(1),
    );
    if (!document) return Response.json({ error: "Extraction run not found." }, { status: 404 });
    const contentType = typeof document.metadata === "object" && document.metadata !== null
      && "contentType" in document.metadata && typeof document.metadata.contentType === "string"
      ? document.metadata.contentType
      : "";
    if (!previewTypes.has(contentType)) {
      return Response.json({ error: "This document type has no inline preview." }, { status: 415 });
    }

    const { client, bucket } = await getObjectStorage();
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: document.storageKey,
        ResponseContentType: contentType,
        ResponseContentDisposition: "inline",
      }),
      { expiresIn: 300 },
    );
    return Response.redirect(url);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to create review preview link.", error);
    return Response.json({ error: "Unable to create document preview." }, { status: 500 });
  }
}
