import "dotenv/config";
import { Worker, type Job } from "bullmq";
import {
  DeadLetterJobData,
  ExtractionJobData,
  EXTRACTION_QUEUE_NAME,
  getDeadLetterQueue,
} from "../src/queue/extraction";
import { closeRedisConnection, getRedisConnection } from "../src/queue/connection";
import { closeConnectionHealthQueue } from "../src/queue/connection-health";
import { closeDeliveryQueues } from "../src/queue/delivery";
import { processExtraction } from "./process-extraction";
import { createDeliveryWorker } from "./delivery-worker";
import { createConnectionHealthWorker } from "./connection-health-worker";
import { createEmailRetentionWorker } from "./email-retention-worker";
import { closeEmailRetentionQueue } from "../src/queue/email-retention";

const worker = new Worker<ExtractionJobData>(
  EXTRACTION_QUEUE_NAME,
  async (job) => processExtraction(job.data),
  {
    connection: getRedisConnection(),
    concurrency: 2,
  },
);
const deliveryWorker = createDeliveryWorker();
const connectionHealthWorker = createConnectionHealthWorker();
const emailRetentionWorker = createEmailRetentionWorker();

async function moveToDeadLetter(job: Job<ExtractionJobData>, failureReason: string) {
  const deadLetterData: DeadLetterJobData = {
    originalJobId: job.id ?? "unknown",
    extraction: job.data,
    attemptsMade: job.attemptsMade,
    failureReason,
    failedAt: new Date().toISOString(),
  };
  await getDeadLetterQueue().add("failed-extraction", deadLetterData);
}

worker.on("ready", () => console.info("Extraction worker is ready."));
worker.on("completed", (job) => console.info(`Extraction job ${job.id} completed.`));
worker.on("failed", (job, error) => {
  if (!job) return;
  console.error(`Extraction job ${job.id} failed on attempt ${job.attemptsMade}.`, error);
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
  void moveToDeadLetter(job, error.message).catch((deadLetterError: unknown) => {
    console.error(`Unable to record dead-letter job ${job.id}.`, deadLetterError);
  });
});
worker.on("error", (error) => console.error("Extraction worker error.", error));

async function shutdown(signal: string) {
  console.info(`Shutting down extraction worker after ${signal}.`);
  await worker.close();
  await deliveryWorker.close();
  await connectionHealthWorker.close();
  await emailRetentionWorker.close();
  await getDeadLetterQueue().close();
  await closeConnectionHealthQueue();
  await closeEmailRetentionQueue();
  await closeDeliveryQueues();
  await closeRedisConnection();
}

process.once("SIGINT", () => {
  void shutdown("SIGINT").catch((error: unknown) => {
    console.error("Extraction worker shutdown failed.", error);
    process.exitCode = 1;
  });
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM").catch((error: unknown) => {
    console.error("Extraction worker shutdown failed.", error);
    process.exitCode = 1;
  });
});
