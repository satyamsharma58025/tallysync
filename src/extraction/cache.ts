import { z } from "zod";
import { getRedisConnection } from "../queue/connection";
import type { ExtractionTemplate, PipelineResult } from "./types";

const cacheEntrySchema = z.object({
  model: z.string(),
  provider: z.string(),
  result: z.object({
    data: z.unknown(),
    fields: z.array(z.object({
      path: z.string(),
      value: z.unknown(),
      confidence: z.number(),
      page: z.number().nullable(),
      bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
      sourceText: z.string().nullable(),
    })),
    issues: z.array(z.object({
      path: z.string(),
      severity: z.enum(["error", "warning"]),
      message: z.string(),
    })),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    promptVersion: z.string(),
    pageCount: z.number().int().positive(),
    ocrFallbackPages: z.array(z.number().int().positive()),
  }),
});

export interface ExtractionCacheEntry {
  model: string;
  provider: string;
  result: PipelineResult;
}

export function extractionCacheKey(tenantId: string, fileHash: string, template: ExtractionTemplate) {
  return `extraction-cache:${tenantId}:${fileHash}:${template.key}:v${template.version}`;
}

export async function getCachedExtraction(key: string): Promise<ExtractionCacheEntry | null> {
  const redis = getRedisConnection();
  const serialized = await redis.get(key);
  if (!serialized) return null;

  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch (error) {
    console.error("Discarding malformed cached extraction.", error);
    await redis.del(key);
    return null;
  }
  const parsed = cacheEntrySchema.safeParse(value);
  if (!parsed.success) {
    console.error("Discarding invalid cached extraction.", parsed.error);
    await redis.del(key);
    return null;
  }
  return parsed.data;
}

export async function cacheExtraction(
  key: string,
  entry: ExtractionCacheEntry,
  ttlSeconds = 30 * 24 * 60 * 60,
) {
  await getRedisConnection().set(key, JSON.stringify(entry), "EX", ttlSeconds);
}
