import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import {
  auditEvents,
  documents,
  extractedFields,
  extractionRuns,
  templateExamples,
  templates,
} from "../src/db/schema";
import { withTenant } from "../src/db";
import {
  cacheExtraction,
  extractionCacheKey,
  getCachedExtraction,
} from "../src/extraction/cache";
import { ClaudeExtractionProvider } from "../src/extraction/providers/claude";
import { executeExtraction } from "../src/extraction/pipeline";
import { estimateClaudeCostUsd } from "../src/extraction/pricing";
import type { ExtractionProvider, ExtractionTemplate, PipelineResult } from "../src/extraction/types";
import type { ExtractionJobData } from "../src/queue/extraction";
import { getObjectStorage } from "../src/storage/s3";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function processExtraction(
  job: ExtractionJobData,
  provider?: ExtractionProvider,
) {
  const startedAt = performance.now();
  try {
    const [context] = await withTenant(job.tenantId, (tx) =>
      tx.select({
        documentId: documents.id,
        documentHash: documents.sha256,
        storageKey: documents.storageKey,
        metadata: documents.metadata,
        runId: extractionRuns.id,
        runStatus: extractionRuns.status,
        templateId: templates.id,
        templateKey: templates.key,
        templateVersion: templates.version,
        jsonSchema: templates.jsonSchema,
        rules: templates.rules,
      }).from(documents)
        .innerJoin(extractionRuns, and(
          eq(extractionRuns.documentId, documents.id),
          eq(extractionRuns.tenantId, documents.tenantId),
        ))
        .innerJoin(templates, and(
          eq(templates.id, extractionRuns.templateId),
          eq(templates.version, extractionRuns.templateVersion),
        ))
        .where(and(
          eq(documents.id, job.documentId),
          eq(extractionRuns.id, job.runId),
          eq(documents.tenantId, job.tenantId),
          eq(extractionRuns.templateId, job.templateId),
          eq(extractionRuns.templateVersion, job.templateVersion),
        ))
        .limit(1),
    );
    if (!context) throw new Error("Extraction job references unavailable tenant data.");
    if (context.documentHash !== job.fileHash) {
      throw new Error("Document hash changed after the extraction job was queued.");
    }
    if (!isRecord(context.metadata) || typeof context.metadata.contentType !== "string") {
      throw new Error("Document content type is missing.");
    }
    if (!isRecord(context.jsonSchema)) throw new Error("Template JSON schema is invalid.");

    if (["completed", "needs_review", "approved", "rejected"].includes(context.runStatus)) {
      return { status: context.runStatus, cached: true };
    }

    await withTenant(job.tenantId, async (tx) => {
      await tx.update(extractionRuns)
        .set({ status: "processing", error: null })
        .where(eq(extractionRuns.id, job.runId));
      await tx.update(documents)
        .set({ status: "processing" })
        .where(eq(documents.id, job.documentId));
    });

    const template: ExtractionTemplate = {
      id: context.templateId,
      key: context.templateKey,
      version: context.templateVersion,
      jsonSchema: context.jsonSchema,
      rules: context.rules,
    };
    const cacheKey = extractionCacheKey(job.tenantId, job.fileHash, template);
    const cached = await getCachedExtraction(cacheKey);
    let result: PipelineResult;
    let providerName: string;
    let model: string;
    let cacheHit: boolean;

    if (cached) {
      result = { ...cached.result, inputTokens: 0, outputTokens: 0 };
      providerName = cached.provider;
      model = cached.model;
      cacheHit = true;
    } else {
      const { client, bucket } = await getObjectStorage();
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: context.storageKey }));
      if (!object.Body) throw new Error("Stored document object has no body.");
      const bytes = await object.Body.transformToByteArray();
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (actualHash !== job.fileHash) throw new Error("Stored document checksum does not match.");

      const activeProvider = provider ?? new ClaudeExtractionProvider();
      const examples = await withTenant(job.tenantId, (tx) =>
        tx.select({
          sourceText: templateExamples.sourceText,
          expectedOutput: templateExamples.expectedOutput,
        }).from(templateExamples)
          .where(and(
            eq(templateExamples.tenantId, job.tenantId),
            eq(templateExamples.templateId, job.templateId),
            eq(templateExamples.templateVersion, job.templateVersion),
          ))
          .orderBy(desc(templateExamples.createdAt))
          .limit(100),
      );
      result = await executeExtraction(
        { bytes, contentType: context.metadata.contentType },
        { ...template, examples },
        activeProvider,
      );
      providerName = activeProvider.name;
      model = activeProvider.model;
      cacheHit = false;
      await cacheExtraction(cacheKey, { provider: providerName, model, result });
    }

    const cost = estimateClaudeCostUsd(model, result.inputTokens, result.outputTokens);
    const requiresReview = result.issues.length > 0;
    const status = requiresReview ? "needs_review" : "completed";
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

    await withTenant(job.tenantId, async (tx) => {
      await tx.delete(extractedFields).where(eq(extractedFields.runId, job.runId));
      if (result.fields.length) {
        await tx.insert(extractedFields).values(result.fields.map((field) => ({
          tenantId: job.tenantId,
          runId: job.runId,
          path: field.path,
          value: field.value,
          confidence: field.confidence.toFixed(4),
          page: field.page,
          bbox: field.bbox,
          sourceText: field.sourceText,
        })));
      }
      await tx.update(extractionRuns).set({
        status,
        provider: providerName,
        model,
        promptVersion: result.promptVersion,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        cost,
        latencyMs,
        error: null,
      }).where(eq(extractionRuns.id, job.runId));
      await tx.update(documents)
        .set({ status: requiresReview ? "needs_review" : "extracted" })
        .where(eq(documents.id, job.documentId));
      await tx.insert(auditEvents).values({
        tenantId: job.tenantId,
        action: "extraction.completed",
        entityType: "extraction_run",
        entityId: job.runId,
        payload: {
          status,
          issueCount: result.issues.length,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          cost,
          latencyMs,
          cacheHit,
          ocrFallbackPages: result.ocrFallbackPages,
        },
      });
    });

    return { status, cacheHit, issueCount: result.issues.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Extraction failed.";
    try {
      await withTenant(job.tenantId, async (tx) => {
        await tx.update(extractionRuns)
          .set({ status: "failed", error: message.slice(0, 2_000) })
          .where(eq(extractionRuns.id, job.runId));
        await tx.update(documents)
          .set({ status: "failed" })
          .where(eq(documents.id, job.documentId));
      });
    } catch (persistError) {
      console.error(`Unable to persist failure for extraction run ${job.runId}.`, persistError);
    }
    console.error(`Extraction run ${job.runId} failed.`, message);
    throw error;
  }
}
