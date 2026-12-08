import { describe, expect, it } from "vitest";
import { makeExtractionJobId, type ExtractionJobData } from "../src/queue/extraction";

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
});
