import { createHash, randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { makeApiProcessingMetadata } from "@/api-keys/processing";
import { withTenant } from "@/db";
import { auditEvents, documents } from "@/db/schema";
import { enqueueApiProcessing } from "@/queue/api-processing";
import { getAntivirusScanner } from "@/storage/antivirus";
import { inspectUploadedFile, sniffUploadContentType, UploadInspectionError } from "@/storage/file-inspection";
import { MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";
import { getObjectStorage } from "@/storage/s3";
import { downloadFolderWatchFile, type FolderWatchFile } from "./providers";
import type { FolderWatchProvider } from "./oauth";

interface FolderWatchIngestion {
  tenantId: string;
  watch: {
    id: string;
    provider: FolderWatchProvider;
    templateKey: string;
    templateVersion: number | null;
  };
  file: FolderWatchFile;
  accessToken: string;
}

function safeFilename(value: string) {
  const basename = value.split(/[\\/]/).at(-1)?.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return basename?.slice(0, 255) || "folder-watch-upload";
}

async function queueExistingDocument(tenantId: string, documentId: string) {
  const [document] = await withTenant(tenantId, (tx) =>
    tx.select({ metadata: documents.metadata }).from(documents).where(and(
      eq(documents.id, documentId),
      eq(documents.tenantId, tenantId),
    )).limit(1),
  );
  if (
    typeof document?.metadata === "object"
    && document.metadata !== null
    && !Array.isArray(document.metadata)
    && "apiProcessing" in document.metadata
  ) {
    await enqueueApiProcessing({ tenantId, documentId });
  }
  return { documentId, duplicate: true };
}

export async function ingestFolderWatchFile(input: FolderWatchIngestion) {
  const bytes = await downloadFolderWatchFile(input.watch.provider, {
    accessToken: input.accessToken,
    fileId: input.file.id,
    ...(input.file.downloadUrl ? { downloadUrl: input.file.downloadUrl } : {}),
  });
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new UploadInspectionError("The provider file exceeds the 25 MB upload limit.");
  }
  const contentType = sniffUploadContentType(bytes);
  if (!contentType) throw new UploadInspectionError("The provider file type is unsupported.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await inspectUploadedFile(bytes, contentType, bytes.byteLength, sha256, getAntivirusScanner());

  const [existing] = await withTenant(input.tenantId, (tx) =>
    tx.select({ id: documents.id }).from(documents).where(and(
      eq(documents.tenantId, input.tenantId),
      eq(documents.sha256, sha256),
    )).limit(1),
  );
  if (existing) return queueExistingDocument(input.tenantId, existing.id);

  const documentId = randomUUID();
  const storageKey = `${input.tenantId}/${documentId}`;
  const storage = await getObjectStorage();
  await storage.client.send(new PutObjectCommand({
    Bucket: storage.bucket,
    Key: storageKey,
    Body: bytes,
    ContentType: contentType,
    Metadata: { sha256, source: input.watch.provider, folderwatch: input.watch.id },
  }));
  try {
    const apiProcessing = await makeApiProcessingMetadata(input.tenantId, documentId, {
      template: input.watch.templateKey,
      deliver: false,
    });
    if (apiProcessing && input.watch.templateVersion !== null) {
      apiProcessing.templateVersion = input.watch.templateVersion;
    }
    const [created] = await withTenant(input.tenantId, async (tx) => {
      const inserted = await tx.insert(documents).values({
        id: documentId,
        tenantId: input.tenantId,
        name: safeFilename(input.file.name),
        status: "uploaded",
        storageKey,
        sha256,
        metadata: {
          contentType,
          size: bytes.byteLength,
          ingestion: "folder_watch",
          folderWatchId: input.watch.id,
          providerFileId: input.file.id,
          ...(apiProcessing ? { apiProcessing } : {}),
        },
      }).onConflictDoNothing({
        target: [documents.tenantId, documents.sha256],
      }).returning({ id: documents.id });
      if (!inserted.length) {
        return tx.select({ id: documents.id }).from(documents).where(and(
          eq(documents.tenantId, input.tenantId),
          eq(documents.sha256, sha256),
        )).limit(1);
      }
      await tx.insert(auditEvents).values({
        tenantId: input.tenantId,
        action: "document.folder_watch_upload",
        entityType: "document",
        entityId: documentId,
        payload: {
          folderWatchId: input.watch.id,
          provider: input.watch.provider,
          providerFileId: input.file.id,
          sha256,
        },
      });
      return inserted;
    });
    if (!created) throw new Error("Unable to create the folder-watch document.");
    if (created.id !== documentId) {
      await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: storageKey }));
      return queueExistingDocument(input.tenantId, created.id);
    }
    if (apiProcessing) await enqueueApiProcessing({ tenantId: input.tenantId, documentId });
    return { documentId, duplicate: false };
  } catch (error) {
    await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: storageKey }));
    throw error;
  }
}
