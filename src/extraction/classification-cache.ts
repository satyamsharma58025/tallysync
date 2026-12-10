import { createHash } from "node:crypto";
import { z } from "zod";
import { getRedisConnection } from "../queue/connection";
import type { ClassificationDecision } from "./classifier";
import type { ExtractionTemplate } from "./types";

const decisionSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("classified"),
    selected: z.object({
      templateId: z.string().uuid(),
      templateKey: z.string(),
      version: z.number().int().positive(),
      confidence: z.number().min(0).max(1),
    }),
    suggestions: z.array(z.object({
      templateId: z.string().uuid(),
      templateKey: z.string(),
      version: z.number().int().positive(),
      confidence: z.number().min(0).max(1),
    })).max(3),
    usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }),
  }),
  z.object({
    status: z.literal("needs_template"),
    suggestions: z.array(z.object({
      templateId: z.string().uuid(),
      templateKey: z.string(),
      version: z.number().int().positive(),
      confidence: z.number().min(0).max(1),
    })).max(3),
    usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }),
  }),
]);

export function classificationCacheKey(
  tenantId: string,
  fileHash: string,
  templates: ExtractionTemplate[],
  threshold: number,
  model: string,
) {
  const versions = templates
    .map((template) => `${template.id}:${template.version}`)
    .sort()
    .join("|");
  const versionHash = createHash("sha256").update(versions).digest("hex");
  return `classification-cache:${tenantId}:${fileHash}:${model}:${threshold}:${versionHash}`;
}

export async function getCachedClassification(key: string): Promise<ClassificationDecision | null> {
  const redis = getRedisConnection();
  const serialized = await redis.get(key);
  if (!serialized) return null;
  try {
    const parsed = decisionSchema.safeParse(JSON.parse(serialized) as unknown);
    if (parsed.success) return parsed.data;
    console.error("Discarding invalid cached classification.", parsed.error);
  } catch (error) {
    console.error("Discarding malformed cached classification.", error);
  }
  await redis.del(key);
  return null;
}

export async function cacheClassification(
  key: string,
  decision: ClassificationDecision,
  ttlSeconds = 24 * 60 * 60,
) {
  await getRedisConnection().set(key, JSON.stringify(decision), "EX", ttlSeconds);
}
