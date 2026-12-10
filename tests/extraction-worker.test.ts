import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import postgres from "postgres";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { afterAll, expect, it, vi } from "vitest";
import { integrationSuite } from "./integration-suite";
import { eq } from "drizzle-orm";
import { getDatabase, withTenant } from "../src/db";
import { documents, extractedFields, extractionRuns, tenants, templates } from "../src/db/schema";
import { extractionCacheKey } from "../src/extraction/cache";
import { MockProvider } from "../src/extraction/providers/mock";
import type { ExtractionTemplate, ProviderResult } from "../src/extraction/types";
import { getRedisConnection } from "../src/queue/connection";
import { getObjectStorage } from "../src/storage/s3";
import type { ExtractionJobData } from "../src/queue/extraction";
import { processExtraction } from "../worker/process-extraction";

vi.mock("server-only", () => ({}));

const configured = Boolean(
  process.env.DATABASE_URL
  && process.env.DATABASE_ADMIN_URL
  && process.env.REDIS_URL
  && process.env.S3_ENDPOINT
  && process.env.S3_BUCKET
  && process.env.S3_REGION
  && process.env.S3_ACCESS_KEY
  && process.env.S3_SECRET_KEY,
);
const owner = configured ? postgres(process.env.DATABASE_ADMIN_URL!, { max: 1 }) : undefined;
const tenantId = randomUUID();
const documentId = randomUUID();
const templateId = randomUUID();
const runId = randomUUID();
const csv = Buffer.from("total\n7.00\n");
const fileHash = createHash("sha256").update(csv).digest("hex");
const storageKey = `${tenantId}/${documentId}/worker-test.csv`;
const template: ExtractionTemplate = {
  id: templateId,
  key: `worker-test-${runId}`,
  version: 1,
  jsonSchema: {
    type: "object",
    properties: { total: { type: "number" } },
    required: ["total"],
    additionalProperties: false,
  },
  rules: [],
};
const result: ProviderResult = {
  data: { total: 7 },
  evidence: [{
    path: "total",
    page: 1,
    bbox: [0.7, 0.8, 0.9, 0.9],
    sourceText: "7.00",
    confidence: 0.97,
  }],
  usage: { inputTokens: 10, outputTokens: 5 },
};

integrationSuite("extraction worker processing", configured, () => {
  afterAll(async () => {
    if (!owner) return;
    const cacheKey = extractionCacheKey(tenantId, fileHash, template);
    await getRedisConnection().del(cacheKey);
    await getRedisConnection().quit();
    const { client, bucket } = await getObjectStorage();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
    client.destroy();
    await owner`delete from tenants where id = ${tenantId}`;
    await owner.end();
    await getDatabase().$client.end();
  });

  it("persists mock extraction results and reuses the hash/version cache", async () => {
    const { client, bucket } = await getObjectStorage();
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      Body: csv,
      ContentType: "text/csv",
    }));

    await withTenant(tenantId, async (tx) => {
      await tx.insert(tenants).values({
        id: tenantId,
        name: "Worker test",
        slug: `worker-test-${runId}`,
      });
      await tx.insert(documents).values({
        id: documentId,
        tenantId,
        name: "worker-test.csv",
        status: "uploaded",
        storageKey,
        sha256: fileHash,
        metadata: { contentType: "text/csv" },
      });
      await tx.insert(templates).values({
        id: templateId,
        tenantId,
        key: template.key,
        version: template.version,
        jsonSchema: template.jsonSchema,
        rules: template.rules,
      });
      await tx.insert(extractionRuns).values({
        id: runId,
        tenantId,
        documentId,
        templateId,
        templateVersion: template.version,
        provider: "mock",
        model: "claude-sonnet-4-6",
        promptVersion: "test",
        status: "queued",
      });
    });

    const job: ExtractionJobData = {
      tenantId,
      runId,
      documentId,
      fileHash,
      templateId,
      templateKey: template.key,
      templateVersion: template.version,
    };
    const provider = new MockProvider(result, result, "claude-sonnet-4-6");
    const first = await processExtraction(job, provider);
    expect(first).toMatchObject({ status: "completed", cacheHit: false, issueCount: 0 });
    expect(provider.calls).toEqual(["classify", "extract", "self-check"]);

    await withTenant(tenantId, async (tx) => {
      await tx.update(extractionRuns).set({ status: "failed" }).where(eq(extractionRuns.id, runId));
      await tx.update(documents).set({ status: "failed" }).where(eq(documents.id, documentId));
    });
    const second = await processExtraction(job, provider);
    expect(second).toMatchObject({ status: "completed", cacheHit: true, issueCount: 0 });

    const persisted = await withTenant(tenantId, async (tx) => ({
      runs: await tx.select().from(extractionRuns).where(eq(extractionRuns.id, runId)),
      fields: await tx.select().from(extractedFields).where(eq(extractedFields.runId, runId)),
      docs: await tx.select().from(documents).where(eq(documents.id, documentId)),
    }));
    expect(persisted.runs[0]).toMatchObject({
      status: "completed",
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(persisted.fields[0]).toMatchObject({
      path: "total",
      value: 7,
      sourceText: "7.00",
      page: 1,
    });
    expect(persisted.docs[0]?.status).toBe("extracted");
  });
});
