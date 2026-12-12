import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const API_PROCESSING_CALLBACK_QUEUE_NAME = "public-api-processing-callbacks";

export interface ApiProcessingCallbackJobData {
  tenantId: string;
  documentId: string;
  eventId: string;
  event: "completed" | "failed" | "needs_template";
  runId?: string;
  status: string;
}

let callbackQueue: Queue<ApiProcessingCallbackJobData> | undefined;

export function getApiProcessingCallbackQueue() {
  callbackQueue ??= new Queue<ApiProcessingCallbackJobData>(API_PROCESSING_CALLBACK_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 8,
      backoff: { type: "exponential", delay: 1_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: false,
    },
  });
  return callbackQueue;
}

export async function enqueueApiProcessingCallback(data: ApiProcessingCallbackJobData) {
  const queue = getApiProcessingCallbackQueue();
  const jobId = `api-callback-${data.eventId}`;
  const existing = await queue.getJob(jobId);
  if (existing && await existing.getState() === "failed") {
    await existing.retry("failed");
  } else if (!existing) {
    await queue.add("notify", data, { jobId });
  }
}

export async function closeApiProcessingCallbackQueue() {
  await callbackQueue?.close();
  callbackQueue = undefined;
}
