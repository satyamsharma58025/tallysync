import { GetObjectCommand } from "@aws-sdk/client-s3";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, templates } from "@/db/schema";
import { env } from "@/env";
import { classifyDocumentAmongTemplates } from "@/extraction/classifier";
import {
  cacheClassification,
  classificationCacheKey,
  getCachedClassification,
} from "@/extraction/classification-cache";
import { preprocessDocument } from "@/extraction/preprocess";
import { ClaudeExtractionProvider } from "@/extraction/providers/claude";
import type { ExtractionTemplate } from "@/extraction/types";
import { getObjectStorage } from "@/storage/s3";

const requestSchema = z.object({ documentId: z.uuid() }).strict();
const classificationRoles = ["owner", "admin", "reviewer", "uploader"] as const;
const threshold = 0.75;

function documentContentType(metadata: unknown) {
  if (typeof metadata !== "object" || metadata === null || !("contentType" in metadata)) return undefined;
  const contentType = metadata.contentType;
  return typeof contentType === "string" ? contentType : undefined;
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...classificationRoles);
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "Classification provider is not configured." }, { status: 503 });
    }

    const body = await request.json().catch(() => undefined);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid documentId is required." }, { status: 400 });
    }

    const [document] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        storageKey: documents.storageKey,
        sha256: documents.sha256,
        metadata: documents.metadata,
      }).from(documents).where(eq(documents.id, parsed.data.documentId)).limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });

    const contentType = documentContentType(document.metadata);
    if (!contentType || !["application/pdf", "image/jpeg", "image/png", "image/tiff", "text/csv"].includes(contentType)) {
      return Response.json({ error: "This document type cannot be classified for extraction." }, { status: 415 });
    }

    const candidates = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        jsonSchema: templates.jsonSchema,
        rules: templates.rules,
      }).from(templates).where(and(
        or(isNull(templates.tenantId), eq(templates.tenantId, actor.tenantId)),
        eq(templates.status, "active"),
      )),
    );
    const extractionTemplates: ExtractionTemplate[] = candidates.map((template) => ({
      ...template,
      jsonSchema: z.record(z.string(), z.unknown()).parse(template.jsonSchema),
    }));
    if (!extractionTemplates.length) {
      await withTenant(actor.tenantId, (tx) =>
        tx.update(documents).set({
          status: "needs_template",
          metadata: sql`${documents.metadata} || '{"classificationSuggestions":[]}'::jsonb`,
        })
          .where(eq(documents.id, document.id)),
      );
      return Response.json({ status: "needs_template", suggestions: [] });
    }

    const provider = new ClaudeExtractionProvider();
    const cacheKey = classificationCacheKey(
      actor.tenantId,
      document.sha256,
      extractionTemplates,
      threshold,
      provider.model,
    );
    const cached = await getCachedClassification(cacheKey);
    if (cached) return Response.json({ ...cached, threshold, cached: true });

    const storage = await getObjectStorage();
    const object = await storage.client.send(new GetObjectCommand({
      Bucket: storage.bucket,
      Key: document.storageKey,
    }));
    if (!object.Body) throw new Error("Stored document has no content.");
    const bytes = await object.Body.transformToByteArray();
    const preprocessed = await preprocessDocument({ bytes, contentType });
    const result = await classifyDocumentAmongTemplates(
      preprocessed,
      extractionTemplates,
      provider,
      threshold,
    );
    if (result.status === "needs_template") {
      await withTenant(actor.tenantId, (tx) =>
        tx.update(documents).set({
          status: "needs_template",
          metadata: sql`${documents.metadata} || ${JSON.stringify({
            classificationSuggestions: result.suggestions,
          })}::jsonb`,
        })
          .where(eq(documents.id, document.id)),
      );
    }
    await cacheClassification(cacheKey, result);
    return Response.json({ ...result, threshold });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to classify document.", error);
    return Response.json({ error: "Unable to classify document." }, { status: 503 });
  }
}
