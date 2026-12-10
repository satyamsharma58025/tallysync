import { describe, expect, it } from "vitest";
import { makeExtractionJobId, type ExtractionJobData } from "../src/queue/extraction";
import {
  jitteredExponentialDelay,
  makeDeliveryIdempotencyKey,
} from "../src/queue/delivery";

const job: ExtractionJobData = {
  tenantId: "tenant-a",
  runId: "run-a",
  documentId: "document-a",
  fileHash: "a".repeat(64),
  templateId: "template-a",
  templateKey: "invoice",
  templateVersion: 1,
};

describe("extraction job identity", () => {
  it("uses tenant, content hash, template key and version for idempotency", () => {
    expect(makeExtractionJobId(job)).toBe(makeExtractionJobId({ ...job }));
    expect(makeExtractionJobId({ ...job, templateVersion: 2 })).not.toBe(makeExtractionJobId(job));
    expect(makeExtractionJobId({ ...job, tenantId: "tenant-b" })).not.toBe(makeExtractionJobId(job));
    expect(makeExtractionJobId({ ...job, templateKey: "receipt" })).not.toBe(makeExtractionJobId(job));
  });

  describe("connector delivery identity and retries", () => {
    it("uses a stable tenant/run/connection/mapping-version identity", () => {
      const identity = ["tenant-a", "run-a", "connection-a", 3] as const;
      expect(makeDeliveryIdempotencyKey(...identity))
        .toBe(makeDeliveryIdempotencyKey(...identity));
      expect(makeDeliveryIdempotencyKey(...identity))
        .not.toBe(makeDeliveryIdempotencyKey("tenant-b", "run-a", "connection-a", 3));
      expect(makeDeliveryIdempotencyKey(...identity))
        .not.toBe(makeDeliveryIdempotencyKey("tenant-a", "run-a", "connection-a", 4));
    });

    it("adds bounded jitter to capped exponential retry delays", () => {
      expect(jitteredExponentialDelay(1, 1_000, () => 0)).toBe(500);
      expect(jitteredExponentialDelay(3, 1_000, () => 0.999)).toBe(3_998);
      expect(jitteredExponentialDelay(20, 1_000, () => 0.999)).toBe(3_598_200);
    });
  });
});
