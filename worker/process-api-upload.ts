import { GetObjectCommand } from "@aws-sdk/client-s3";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { enqueueApprovedRunDeliveries } from "../src/connectors/triggers";
import { z } from "zod";
import { withTenant } from "../src/db";
import { auditEvents, documents, extractionRuns, templates } from "../src/db/schema";
import {
  findApiProcessingTemplate,
  queueApiProcessingCallback,
  type ApiProcessingStage,
  updateApiProcessingStage,
} from "../src/api-keys/processing";
import { env } from "../src/env";
import { enqueueExtractionForDocument } from "../src/extraction/enqueue";
import {
  cacheClassification,
  classificationCacheKey,
  getCachedClassification,
} from "../src/extraction/classification-cache";
import { classifyDocumentAmongTemplates } from "../src/extraction/classifier";
import { preprocessDocument } from "../src/extraction/preprocess";
import { ClaudeExtractionProvider } from "../src/extraction/providers/claude";
import type { ExtractionTemplate } from "../src/extraction/types";
import type { ApiProcessingJobData } from "../src/queue/api-processing";
import { getObjectStorage } from "../src/storage/s3";

const confidenceThreshold = 0.75;
const supportedContentTypes = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "text/csv",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function processApiUpload(job: ApiProcessingJobData) {
  const [document] = await withTenant(job.tenantId, (tx) =>
    tx.select({
      id: documents.id,
      sha256: documents.sha256,
      storageKey: documents.storageKey,
      metadata: documents.metadata,
    }).from(documents).where(eq(documents.id, job.documentId)).limit(1),
  );
  if (!document || !isRecord(document.metadata) || !isRecord(document.metadata.apiProcessing)) {
    throw new Error("Public API processing settings are unavailable.");
  }
  const processing = document.metadata.apiProcessing;
  if (typeof processing.template !== "string" || typeof processing.deliver !== "boolean") {
    throw new Error("Public API processing settings are invalid.");
  }
  if (
    processing.templateVersion !== undefined
    && (!Number.isInteger(processing.templateVersion) || Number(processing.templateVersion) < 1)
  ) {
    throw new Error("Public API processing template version is invalid.");
  }
  await updateApiProcessingStage(
    job.tenantId,
    document.id,
    processing.template === "auto" ? "classifying" : "selecting_template",
  );

  if (processing.template !== "auto") {
    const template = await findApiProcessingTemplate(
      job.tenantId,
      processing.template,
      typeof processing.templateVersion === "number" ? processing.templateVersion : undefined,
    );
    if (!template) {
      await withTenant(job.tenantId, (tx) =>
        tx.update(documents)
          .set({ status: "needs_template" })
          .where(eq(documents.id, document.id)),
      );
      await updateApiProcessingStage(job.tenantId, document.id, "needs_template");
      await queueApiProcessingCallback(job.tenantId, document.id, "needs_template", {
        status: "needs_template",
      });
      return { status: "needs_template" };
    }
    await updateApiProcessingStage(job.tenantId, document.id, "extracting");
    return enqueueExtractionForDocument(job.tenantId, document.id, template.id);
  }

  if (!env.CLAUDE_API_KEY) throw new Error("Classification provider is not configured.");
  const contentType = document.metadata.contentType;
  if (typeof contentType !== "string" || !supportedContentTypes.has(contentType)) {
    throw new Error("This document type cannot be classified for extraction.");
  }
  const candidates = await withTenant(job.tenantId, (tx) =>
    tx.select({
      id: templates.id,
      key: templates.key,
      version: templates.version,
      jsonSchema: templates.jsonSchema,
      rules: templates.rules,
    }).from(templates).where(and(
      or(isNull(templates.tenantId), eq(templates.tenantId, job.tenantId)),
      eq(templates.status, "active"),
    )),
  );
  const extractionTemplates: ExtractionTemplate[] = candidates.map((template) => ({
    ...template,
    jsonSchema: z.record(z.string(), z.unknown()).parse(template.jsonSchema),
  }));
  if (!extractionTemplates.length) {
    await withTenant(job.tenantId, (tx) =>
      tx.update(documents).set({
        status: "needs_template",
        metadata: sql`${documents.metadata} || '{"classificationSuggestions":[]}'::jsonb`,
      }).where(eq(documents.id, document.id)),
    );
    await updateApiProcessingStage(job.tenantId, document.id, "needs_template");
    await queueApiProcessingCallback(job.tenantId, document.id, "needs_template", {
      status: "needs_template",
    });
    return { status: "needs_template" };
  }

  const provider = new ClaudeExtractionProvider();
  const cacheKey = classificationCacheKey(
    job.tenantId,
    document.sha256,
    extractionTemplates,
    confidenceThreshold,
    provider.model,
  );
  let result = await getCachedClassification(cacheKey);
  if (!result) {
    const storage = await getObjectStorage();
    const object = await storage.client.send(new GetObjectCommand({
      Bucket: storage.bucket,
      Key: document.storageKey,
    }));
    if (!object.Body) throw new Error("Stored document has no content.");
    const bytes = await object.Body.transformToByteArray();
    const preprocessed = await preprocessDocument({ bytes, contentType });
    result = await classifyDocumentAmongTemplates(
      preprocessed,
      extractionTemplates,
      provider,
      confidenceThreshold,
    );
    await cacheClassification(cacheKey, result);
  }

  if (result.status === "needs_template") {
    await withTenant(job.tenantId, (tx) =>
      tx.update(documents).set({
        status: "needs_template",
        metadata: sql`${documents.metadata} || ${JSON.stringify({
          classificationSuggestions: result.suggestions,
        })}::jsonb`,
      }).where(eq(documents.id, document.id)),
    );
    await updateApiProcessingStage(job.tenantId, document.id, "needs_template");
    await queueApiProcessingCallback(job.tenantId, document.id, "needs_template", {
      status: "needs_template",
    });
    return { status: "needs_template", suggestions: result.suggestions };
  }
  await withTenant(job.tenantId, (tx) =>
    tx.update(documents).set({
      metadata: sql`${documents.metadata} || ${JSON.stringify({
        classification: {
          templateId: result.selected.templateId,
          templateKey: result.selected.templateKey,
          version: result.selected.version,
          confidence: result.selected.confidence,
        },
      })}::jsonb`,
    }).where(eq(documents.id, document.id)),
  );
  await updateApiProcessingStage(job.tenantId, document.id, "extracting");
  return enqueueExtractionForDocument(job.tenantId, document.id, result.selected.templateId);
}

export async function finalizeApiExtraction(
  job: { tenantId: string; documentId: string; runId: string },
  extractionStatus: string,
) {
  const [document] = await withTenant(job.tenantId, (tx) =>
    tx.select({ metadata: documents.metadata })
      .from(documents)
      .where(and(eq(documents.id, job.documentId), eq(documents.tenantId, job.tenantId)))
      .limit(1),
  );
  if (!document || !isRecord(document.metadata) || !isRecord(document.metadata.apiProcessing)) return;
  const processing = document.metadata.apiProcessing;
  let status = extractionStatus;
  if (processing.deliver === true && ["completed", "approved"].includes(extractionStatus)) {
    await updateApiProcessingStage(job.tenantId, job.documentId, "delivering");
    if (extractionStatus === "completed") {
      await withTenant(job.tenantId, async (tx) => {
        await tx.update(documents).set({ status: "approved" })
          .where(eq(documents.id, job.documentId));
        await tx.update(extractionRuns)
          .set({ status: "approved" })
          .where(eq(extractionRuns.id, job.runId));
        await tx.insert(auditEvents).values({
          tenantId: job.tenantId,
          action: "extraction.api_auto_approved",
          entityType: "extraction_run",
          entityId: job.runId,
          payload: { reason: "public_api_deliver_requested" },
        });
      });
    }
    const deliveryResult = await enqueueApprovedRunDeliveries(job.tenantId, job.runId);
    status = deliveryResult.state === "ready"
      ? deliveryResult.deliveries.length > 0 ? "delivery_queued" : "approved"
      : "approved_no_delivery";
  }
  const stage: ApiProcessingStage = status === "needs_review"
    ? "needs_review"
    : status === "delivery_queued"
      ? "delivery_queued"
      : status === "failed"
        ? "failed"
        : "completed";
  await updateApiProcessingStage(job.tenantId, job.documentId, stage);
  await queueApiProcessingCallback(job.tenantId, job.documentId, "completed", {
    runId: job.runId,
    status,
  });
}
