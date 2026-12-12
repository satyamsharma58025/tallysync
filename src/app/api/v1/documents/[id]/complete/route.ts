import { DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import {
  ApiProcessingConfigurationError,
  makeApiProcessingMetadata,
} from "@/api-keys/processing";
import { parseApiUploadBody } from "@/api-keys/processing-schema";
import { enqueueApiProcessing } from "@/queue/api-processing";
import { withTenant } from "@/db";
import { auditEvents, documents } from "@/db/schema";
import { getAntivirusScanner, AntivirusUnavailableError, MalwareDetectedError } from "@/storage/antivirus";
import { inspectUploadedFile, UploadInspectionError } from "@/storage/file-inspection";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { documentIdSchema } from "@/storage/upload-validation";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let objectKey: string | undefined;
  let storage: Awaited<ReturnType<typeof getObjectStorage>> | undefined;
  let documentPersisted = false;
  try {
    const key = await authenticateApiKey(request, "documents:write");
    const { id } = await params;
    if (!documentIdSchema.safeParse(id).success) return Response.json({ error: "Invalid upload identifier." }, { status: 400 });
    const parsed = parseApiUploadBody(await request.json().catch(() => undefined));
    if (!parsed.success) return Response.json({ error: "Invalid file details or unsupported file type." }, { status: 400 });
    objectKey = `${key.tenantId}/${id}`;
    storage = await getObjectStorage();
    const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
    if (!object.Body || object.ContentLength !== parsed.data.size || object.ContentType !== parsed.data.contentType) {
      await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
      return Response.json({ error: "Uploaded object does not match the declared metadata." }, { status: 400 });
    }
    const bytes = await object.Body.transformToByteArray();
    await inspectUploadedFile(bytes, parsed.data.contentType, parsed.data.size, parsed.data.sha256, getAntivirusScanner());
    const [existing] = await withTenant(key.tenantId, (tx) =>
      tx.select({ id: documents.id, name: documents.name, createdAt: documents.createdAt })
        .from(documents).where(and(
          eq(documents.tenantId, key.tenantId),
          eq(documents.sha256, parsed.data.sha256),
        )).limit(1),
    );
    if (existing) {
      if (existing.id !== id) await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
      return Response.json({ duplicate: { ...existing, createdAt: existing.createdAt.toISOString() } });
    }
    const apiProcessing = await makeApiProcessingMetadata(key.tenantId, id, parsed.data);
    const [created] = await withTenant(key.tenantId, async (tx) => {
      const inserted = await tx.insert(documents).values({
        id,
        tenantId: key.tenantId,
        name: parsed.data.name,
        status: "uploaded",
        storageKey: objectKey!,
        sha256: parsed.data.sha256,
        metadata: {
          contentType: parsed.data.contentType,
          size: parsed.data.size,
          ingestion: "public_api_presigned",
          ...(apiProcessing ? { apiProcessing } : {}),
        },
      }).onConflictDoNothing({ target: [documents.tenantId, documents.sha256] })
        .returning({
          id: documents.id,
          name: documents.name,
          status: documents.status,
          createdAt: documents.createdAt,
        });
      if (inserted.length) {
        await tx.insert(auditEvents).values({
          tenantId: key.tenantId,
          action: "document.api_upload",
          entityType: "document",
          entityId: id,
          payload: { sha256: parsed.data.sha256, apiKeyId: key.id, method: "presigned" },
        });
        return inserted;
      }
      return tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        createdAt: documents.createdAt,
      }).from(documents).where(and(
        eq(documents.tenantId, key.tenantId),
        eq(documents.sha256, parsed.data.sha256),
      )).limit(1);
    });
    if (!created) throw new Error("Document insert did not return a row.");
    documentPersisted = created.id === id;
    if (created.id !== id) {
      await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
      return Response.json({ duplicate: { ...created, createdAt: created.createdAt.toISOString() } });
    }
    let processing: { jobId: string; duplicate: boolean } | undefined;
    if (apiProcessing) {
      try {
        processing = await enqueueApiProcessing({ tenantId: key.tenantId, documentId: id });
      } catch (error) {
        await withTenant(key.tenantId, (tx) =>
          tx.update(documents).set({ status: "failed" }).where(eq(documents.id, id)),
        );
        throw error;
      }
    }
    return Response.json({
      document: { ...created, createdAt: created.createdAt.toISOString() },
      ...(processing ? { processing: { status: "queued", ...processing } } : {}),
    }, { status: 201 });
  } catch (error) {
    if (objectKey && storage && !documentPersisted) {
      try {
        await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
      } catch (cleanupError) {
        console.error("Unable to remove invalid public API upload object.", cleanupError);
      }
    }
    if (error instanceof UploadInspectionError || error instanceof MalwareDetectedError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof AntivirusUnavailableError || error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof ApiProcessingConfigurationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (documentPersisted) {
      console.error("Unable to enqueue public API processing.", error);
      return Response.json({ error: "Document was uploaded, but processing could not be queued." }, { status: 503 });
    }
    return apiKeyErrorResponse(error);
  }
}
