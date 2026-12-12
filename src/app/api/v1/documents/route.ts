import { createHash, randomUUID } from "node:crypto";
import { connection } from "next/server";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import {
  ApiProcessingConfigurationError,
  makeApiProcessingMetadata,
} from "@/api-keys/processing";
import { parseMultipartApiProcessingOptions } from "@/api-keys/processing-schema";
import { enqueueApiProcessing } from "@/queue/api-processing";
import { getRedisConnection } from "@/queue/connection";
import { withTenant } from "@/db";
import { auditEvents, documents } from "@/db/schema";
import { getAntivirusScanner, AntivirusUnavailableError, MalwareDetectedError } from "@/storage/antivirus";
import { inspectUploadedFile, sniffUploadContentType, UploadInspectionError } from "@/storage/file-inspection";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.string().max(32).optional(),
});

export async function GET(request: Request) {
  await connection();
  try {
    const key = await authenticateApiKey(request, "documents:read");
    const query = listQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return Response.json({ error: "Invalid document filters." }, { status: 400 });
    const { page, pageSize, status } = query.data;
    const result = await withTenant(key.tenantId, async (tx) => {
      const filters = [
        eq(documents.tenantId, key.tenantId),
        status ? eq(documents.status, status) : undefined,
      ];
      const [countRow] = await tx.select({ total: sql<number>`count(*)::int` })
        .from(documents).where(and(...filters));
      const items = await tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        createdAt: documents.createdAt,
      }).from(documents).where(and(...filters))
        .orderBy(desc(documents.createdAt))
        .limit(pageSize).offset((page - 1) * pageSize);
      return { total: countRow?.total ?? 0, items };
    });
    return Response.json({
      documents: result.items.map((item) => ({ ...item, createdAt: item.createdAt.toISOString() })),
      pagination: { page, pageSize, total: result.total },
    });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let uploadedKey: string | undefined;
  let storage: Awaited<ReturnType<typeof getObjectStorage>> | undefined;
  let documentPersisted = false;
  let idempotencyRedisKey: string | undefined;
  let idempotencyLock = false;
  try {
    const key = await authenticateApiKey(request, "documents:write");
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return Response.json({ error: "Provide a multipart file field." }, { status: 400 });
    const processingOptions = parseMultipartApiProcessingOptions(form);
    if (!processingOptions.success) {
      return Response.json({ error: "Invalid template, delivery or callback options." }, { status: 400 });
    }
    if (file.size < 1 || file.size > MAX_UPLOAD_BYTES) {
      return Response.json({ error: "File must be between 1 byte and 25 MB." }, { status: 413 });
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentType = sniffUploadContentType(bytes);
    if (!contentType || !ALLOWED_UPLOAD_TYPES.includes(contentType)) {
      return Response.json({ error: "The file type is not supported or does not match its content." }, { status: 415 });
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const idempotencyKey = request.headers.get("idempotency-key");
    if (idempotencyKey) {
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
        return Response.json({ error: "Idempotency-Key must be 1–128 safe ASCII characters." }, { status: 400 });
      }
      const requestHash = createHash("sha256")
        .update(sha256)
        .update("\0")
        .update(file.name)
        .digest("hex");
      idempotencyRedisKey = `public-api-idempotency:${key.tenantId}:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
      const redis = getRedisConnection();
      const state = JSON.stringify({ state: "processing", requestHash });
      const claimed = await redis.set(idempotencyRedisKey, state, "EX", 86_400, "NX");
      if (claimed !== "OK") {
        const saved = await redis.get(idempotencyRedisKey);
        if (!saved) {
          return Response.json({ error: "This request is already being processed; retry shortly." }, { status: 409 });
        }
        let previous: { state?: string; requestHash?: string; status?: number; body?: unknown };
        try {
          previous = JSON.parse(saved) as typeof previous;
        } catch {
          return Response.json({ error: "This idempotency key is currently unavailable." }, { status: 409 });
        }
        if (previous.requestHash !== requestHash) {
          return Response.json({ error: "Idempotency-Key was already used with a different request." }, { status: 409 });
        }
        if (previous.state === "completed" && previous.body !== undefined) {
          return Response.json(previous.body, { status: previous.status ?? 200 });
        }
        return Response.json({ error: "This request is already being processed; retry shortly." }, { status: 409 });
      }
      idempotencyLock = true;
    }
    await inspectUploadedFile(bytes, contentType, file.size, sha256, getAntivirusScanner());
    const [existing] = await withTenant(key.tenantId, (tx) =>
      tx.select({ id: documents.id, name: documents.name, createdAt: documents.createdAt })
        .from(documents).where(and(
          eq(documents.tenantId, key.tenantId),
          eq(documents.sha256, sha256),
        )).limit(1),
    );
    if (existing) {
      const body = { duplicate: { ...existing, createdAt: existing.createdAt.toISOString() } };
      if (idempotencyRedisKey && idempotencyLock) {
        await getRedisConnection().set(idempotencyRedisKey, JSON.stringify({
          state: "completed",
          requestHash: createHash("sha256").update(sha256).update("\0").update(file.name).digest("hex"),
          status: 200,
          body,
        }), "EX", 86_400);
        idempotencyLock = false;
      }
      return Response.json(body);
    }
    const documentId = randomUUID();
    const apiProcessing = await makeApiProcessingMetadata(
      key.tenantId,
      documentId,
      processingOptions.data,
    );
    const objectKey = `${key.tenantId}/${documentId}`;
    uploadedKey = objectKey;
    storage = await getObjectStorage();
    await storage.client.send(new PutObjectCommand({
      Bucket: storage.bucket,
      Key: objectKey,
      Body: bytes,
      ContentType: contentType,
      Metadata: { sha256 },
    }));
    const [created] = await withTenant(key.tenantId, async (tx) => {
      const inserted = await tx.insert(documents).values({
        id: documentId,
        tenantId: key.tenantId,
        name: file.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255) || "upload",
        status: "uploaded",
        storageKey: objectKey,
        sha256,
        metadata: {
          contentType,
          size: bytes.byteLength,
          ingestion: "public_api",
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
          entityId: documentId,
          payload: { sha256, apiKeyId: key.id },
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
        eq(documents.sha256, sha256),
      )).limit(1);
    });
    if (!created) throw new Error("Document insert did not return a row.");
    documentPersisted = created.id === documentId;
    if (created.id !== documentId) {
      await storage.client.send(new DeleteObjectCommand({
        Bucket: storage.bucket,
        Key: uploadedKey,
      }));
      const body = { duplicate: { ...created, createdAt: created.createdAt.toISOString() } };
      if (idempotencyRedisKey && idempotencyLock) {
        await getRedisConnection().set(idempotencyRedisKey, JSON.stringify({
          state: "completed",
          requestHash: createHash("sha256").update(sha256).update("\0").update(file.name).digest("hex"),
          status: 200,
          body,
        }), "EX", 86_400);
        idempotencyLock = false;
      }
      return Response.json(body);
    }
    let processing: { jobId: string; duplicate: boolean } | undefined;
    if (apiProcessing) {
      try {
        processing = await enqueueApiProcessing({ tenantId: key.tenantId, documentId });
      } catch (error) {
        await withTenant(key.tenantId, (tx) =>
          tx.update(documents).set({ status: "failed" }).where(eq(documents.id, documentId)),
        );
        throw error;
      }
    }
    const body = {
      document: { ...created, createdAt: created.createdAt.toISOString() },
      ...(processing ? { processing: { status: "queued", ...processing } } : {}),
    };
    if (idempotencyRedisKey && idempotencyLock) {
      await getRedisConnection().set(idempotencyRedisKey, JSON.stringify({
        state: "completed",
        requestHash: createHash("sha256").update(sha256).update("\0").update(file.name).digest("hex"),
        status: 201,
        body,
      }), "EX", 86_400);
      idempotencyLock = false;
    }
    return Response.json(body, { status: 201 });
  } catch (error) {
    if (idempotencyRedisKey && idempotencyLock) {
      try {
        await getRedisConnection().del(idempotencyRedisKey);
      } catch (cleanupError) {
        console.error("Unable to release failed API idempotency claim.", cleanupError);
      }
    }
    if (uploadedKey && storage && !documentPersisted) {
      try {
        await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: uploadedKey }));
      } catch (cleanupError) {
        console.error("Unable to clean up incomplete public API upload.", cleanupError);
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
