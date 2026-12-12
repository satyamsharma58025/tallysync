import { createHash, randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { auditEvents, documents } from "@/db/schema";
import {
  AntivirusUnavailableError,
  getAntivirusScanner,
  MalwareDetectedError,
} from "@/storage/antivirus";
import {
  inspectUploadedFile,
  sniffUploadContentType,
  UploadInspectionError,
} from "@/storage/file-inspection";
import {
  getObjectStorage,
  StorageNotConfiguredError,
} from "@/storage/s3";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";
import {
  extractZipEntries,
  MAX_ZIP_BYTES,
  ZipIngestionError,
} from "@/storage/zip-ingestion";

const uploadRoles = ["owner", "admin", "uploader"] as const;
const extensionContentTypes: Record<string, (typeof ALLOWED_UPLOAD_TYPES)[number]> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".csv": "text/csv",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const retryEntrySchema = z.string().min(1).max(255);

function safeDocumentName(name: string) {
  return name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255);
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...uploadRoles);
    const headerContentLength = request.headers.get("content-length");
    const contentLength = headerContentLength === null ? 0 : Number(headerContentLength);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      return Response.json({ error: "Invalid ZIP upload content length." }, { status: 400 });
    }
    if (contentLength > MAX_ZIP_BYTES + 1024 * 1024) {
      return Response.json({ error: "ZIP upload cannot exceed 50 MB." }, { status: 413 });
    }

    const form = await request.formData();
    const archive = form.get("archive");
    if (!(archive instanceof File) || archive.size < 22 || archive.size > MAX_ZIP_BYTES) {
      return Response.json({ error: "Choose a ZIP archive between 22 bytes and 50 MB." }, { status: 400 });
    }
    if (archive.name && !archive.name.toLocaleLowerCase("en-US").endsWith(".zip")) {
      return Response.json({ error: "Bulk upload requires a .zip archive." }, { status: 415 });
    }
    const archiveBytes = new Uint8Array(await archive.arrayBuffer());
    await getAntivirusScanner().scan(archiveBytes);
    const entries = extractZipEntries(archiveBytes);
    const requestedRetry = new URL(request.url).searchParams.get("only");
    const retryName = requestedRetry ? retryEntrySchema.safeParse(requestedRetry) : undefined;
    if (requestedRetry && !retryName?.success) {
      return Response.json({ error: "Invalid ZIP retry entry." }, { status: 400 });
    }
    const selectedEntries = retryName?.success
      ? entries.filter((entry) => entry.name === retryName.data)
      : entries;
    if (retryName?.success && !selectedEntries.length) {
      return Response.json({ error: "The selected retry entry was not found in this ZIP." }, { status: 404 });
    }

    const storage = await getObjectStorage();
    const scanner = getAntivirusScanner();
    const results: Array<{
      name: string;
      status: "uploaded" | "duplicate" | "failed";
      documentId?: string;
      error?: string;
    }> = [];
    for (const entry of selectedEntries) {
      const name = safeDocumentName(entry.name);
      let storageKey: string | undefined;
      try {
        if (!name) throw new UploadInspectionError("ZIP entry has an empty filename.");
        const extension = name.slice(name.lastIndexOf(".")).toLocaleLowerCase("en-US");
        const expectedType = extensionContentTypes[extension];
        const contentType = sniffUploadContentType(entry.bytes);
        if (!expectedType || !contentType || contentType !== expectedType) {
          throw new UploadInspectionError("Entry extension and detected file type do not match an allowed type.");
        }
        if (entry.bytes.byteLength > MAX_UPLOAD_BYTES) {
          throw new UploadInspectionError("ZIP entry exceeds the 25 MB per-file limit.");
        }
        const sha256 = createHash("sha256").update(entry.bytes).digest("hex");
        await inspectUploadedFile(entry.bytes, contentType, entry.bytes.byteLength, sha256, scanner);
        const [existing] = await withTenant(actor.tenantId, (tx) =>
          tx.select({ id: documents.id }).from(documents)
            .where(and(
              eq(documents.tenantId, actor.tenantId),
              eq(documents.sha256, sha256),
            )).limit(1),
        );
        if (existing) {
          results.push({ name, status: "duplicate", documentId: existing.id });
          continue;
        }

        const documentId = randomUUID();
        const objectKey = `${actor.tenantId}/${documentId}`;
        storageKey = objectKey;
        await storage.client.send(new PutObjectCommand({
          Bucket: storage.bucket,
          Key: objectKey,
          Body: entry.bytes,
          ContentType: contentType,
          Metadata: { sha256 },
        }));
        const [created] = await withTenant(actor.tenantId, async (tx) => {
          const inserted = await tx.insert(documents).values({
            id: documentId,
            tenantId: actor.tenantId,
            name,
            status: "uploaded",
            storageKey: objectKey,
            sha256,
            metadata: {
              contentType,
              size: entry.bytes.byteLength,
              bulkArchiveEntry: entry.name,
            },
          }).onConflictDoNothing({ target: [documents.tenantId, documents.sha256] })
            .returning({ id: documents.id });
          if (inserted.length) {
            await tx.insert(auditEvents).values({
              tenantId: actor.tenantId,
              actor: actor.userId,
              action: "document.bulk_upload",
              entityType: "document",
              entityId: documentId,
              payload: { archiveEntry: entry.name, sha256 },
            });
            return inserted;
          }
          return tx.select({ id: documents.id }).from(documents)
            .where(and(
              eq(documents.tenantId, actor.tenantId),
              eq(documents.sha256, sha256),
            )).limit(1);
        });
        if (!created) throw new Error("Document insert did not return a row.");
        if (created.id !== documentId) {
          await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: objectKey }));
          results.push({ name, status: "duplicate", documentId: created.id });
        } else {
          results.push({ name, status: "uploaded", documentId });
        }
      } catch (error) {
        if (storageKey) {
          try {
            await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: storageKey }));
          } catch (cleanupError) {
            console.error("Unable to remove incomplete bulk-upload object.", cleanupError);
          }
        }
        if (error instanceof UploadInspectionError || error instanceof MalwareDetectedError) {
          results.push({ name, status: "failed", error: error.message });
        } else if (error instanceof AntivirusUnavailableError) {
          console.error("Antivirus scan could not be completed for a ZIP entry.", error);
          results.push({ name, status: "failed", error: "Malware scan is temporarily unavailable." });
        } else {
          console.error("Unable to process ZIP entry.", error);
          results.push({ name, status: "failed", error: "Unable to process this archive entry." });
        }
      }
    }
    return Response.json({
      archive: archive.name,
      files: results,
      totals: {
        uploaded: results.filter((result) => result.status === "uploaded").length,
        duplicates: results.filter((result) => result.status === "duplicate").length,
        failed: results.filter((result) => result.status === "failed").length,
      },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof UploadInspectionError || error instanceof ZipIngestionError || error instanceof MalwareDetectedError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof AntivirusUnavailableError) {
      console.error("Antivirus scan could not be completed for a ZIP archive.", error);
      return Response.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to process ZIP bulk upload.", error);
    return Response.json({ error: "Unable to process ZIP bulk upload." }, { status: 500 });
  }
}
