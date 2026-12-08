import { createHash } from "node:crypto";
import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const EXTRACTION_QUEUE_NAME = "document-extraction";
export const DEAD_LETTER_QUEUE_NAME = "document-extraction-dead-letter";

export interface ExtractionJobData {
  tenantId: string;
  runId: string;
  documentId: string;
  fileHash: string;
  templateId: string;
  templateKey: string;
  templateVersion: number;
}

export interface DeadLetterJobData {
  originalJobId: string;
  extraction: ExtractionJobData;
  attemptsMade: number;
  failureReason: string;
  failedAt: string;
}

let extractionQueue: Queue<ExtractionJobData> | undefined;
let deadLetterQueue: Queue<DeadLetterJobData> | undefined;

export function makeExtractionJobId(data: ExtractionJobData) {
  const digest = createHash("sha256")
    .update(`${data.tenantId}:${data.fileHash}:${data.templateKey}:${data.templateVersion}`)
    .digest("hex");
  return `extract-${digest}`;
}

export function getExtractionQueue() {
  extractionQueue ??= new Queue<ExtractionJobData>(EXTRACTION_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 1_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: false,
    },
  });
  return extractionQueue;
}

export function getDeadLetterQueue() {
  deadLetterQueue ??= new Queue<DeadLetterJobData>(DEAD_LETTER_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      removeOnComplete: false,
      removeOnFail: false,
    },
  });
  return deadLetterQueue;
}
