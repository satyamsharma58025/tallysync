import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const API_PROCESSING_QUEUE_NAME = "public-api-processing";

export interface ApiProcessingJobData {
  tenantId: string;
  documentId: string;
}

let apiProcessingQueue: Queue<ApiProcessingJobData> | undefined;

export function getApiProcessingQueue() {
  apiProcessingQueue ??= new Queue<ApiProcessingJobData>(API_PROCESSING_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 1_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: false,
    },
  });
  return apiProcessingQueue;
}

export async function enqueueApiProcessing(data: ApiProcessingJobData) {
  const queue = getApiProcessingQueue();
  const jobId = `api-process-${data.documentId}`;
  const existing = await queue.getJob(jobId);
  if (existing && await existing.getState() === "failed") {
    await existing.retry("failed");
  } else if (!existing) {
    await queue.add("process", data, { jobId });
  }
  return { jobId, duplicate: Boolean(existing) };
}

export async function closeApiProcessingQueue() {
  await apiProcessingQueue?.close();
  apiProcessingQueue = undefined;
}
