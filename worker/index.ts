import "dotenv/config";
import { Worker, type Job } from "bullmq";
import {
  DeadLetterJobData,
  ExtractionJobData,
  EXTRACTION_QUEUE_NAME,
  getDeadLetterQueue,
} from "../src/queue/extraction";
import {
  API_PROCESSING_QUEUE_NAME,
  ApiProcessingJobData,
  closeApiProcessingQueue,
} from "../src/queue/api-processing";
import {
  API_PROCESSING_CALLBACK_QUEUE_NAME,
  ApiProcessingCallbackJobData,
  closeApiProcessingCallbackQueue,
} from "../src/queue/api-processing-callback";
import { closeRedisConnection, getRedisConnection } from "../src/queue/connection";
import { closeConnectionHealthQueue } from "../src/queue/connection-health";
import { closeDeliveryQueues } from "../src/queue/delivery";
import { processExtraction } from "./process-extraction";
import { createDeliveryWorker } from "./delivery-worker";
import { createConnectionHealthWorker } from "./connection-health-worker";
import { createEmailRetentionWorker } from "./email-retention-worker";
import { closeEmailRetentionQueue } from "../src/queue/email-retention";
import {
  closeEmailPollingQueue,
  EMAIL_POLLING_QUEUE_NAME,
  type EmailPollingJobData,
} from "../src/queue/email-polling";
import {
  closeFolderWatchQueue,
  FOLDER_WATCH_QUEUE_NAME,
  type FolderWatchPollJobData,
} from "../src/queue/folder-watch";
import { processApiUpload, finalizeApiExtraction } from "./process-api-upload";
import { pollTenantFolderWatches } from "./poll-folder-watches";
import { pollTenantInboundEmail } from "./poll-inbound-email";
import {
  queueApiProcessingCallback,
  sendApiProcessingCallback,
  updateApiProcessingStage,
} from "../src/api-keys/processing";

const worker = new Worker<ExtractionJobData>(
  EXTRACTION_QUEUE_NAME,
  async (job) => {
    const result = await processExtraction(job.data);
    await finalizeApiExtraction(job.data, result.status);
    return result;
  },
  {
    connection: getRedisConnection(),
    concurrency: 2,
  },
);
const apiProcessingWorker = new Worker<ApiProcessingJobData>(
  API_PROCESSING_QUEUE_NAME,
  async (job) => processApiUpload(job.data),
  {
    connection: getRedisConnection(),
    concurrency: 2,
  },
);
const apiProcessingCallbackWorker = new Worker<ApiProcessingCallbackJobData>(
  API_PROCESSING_CALLBACK_QUEUE_NAME,
  async (job) => sendApiProcessingCallback(job.data),
  {
    connection: getRedisConnection(),
    concurrency: 2,
  },
);
const deliveryWorker = createDeliveryWorker();
const connectionHealthWorker = createConnectionHealthWorker();
const emailRetentionWorker = createEmailRetentionWorker();
const emailPollingWorker = new Worker<EmailPollingJobData>(
  EMAIL_POLLING_QUEUE_NAME,
  async (job) => pollTenantInboundEmail(job.data.tenantId),
  {
    connection: getRedisConnection(),
    concurrency: 1,
  },
);
const folderWatchWorker = new Worker<FolderWatchPollJobData>(
  FOLDER_WATCH_QUEUE_NAME,
  async (job) => pollTenantFolderWatches(job.data),
  {
    connection: getRedisConnection(),
    concurrency: 1,
  },
);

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
folderWatchWorker.on("ready", () => console.info("Folder-watch polling worker is ready."));
emailPollingWorker.on("ready", () => console.info("Inbound email polling worker is ready."));
apiProcessingWorker.on("ready", () => console.info("Public API processing worker is ready."));
apiProcessingCallbackWorker.on("ready", () => console.info("Public API callback worker is ready."));
worker.on("completed", (job) => console.info(`Extraction job ${job.id} completed.`));
worker.on("failed", (job, error) => {
  if (!job) return;
  console.error(`Extraction job ${job.id} failed on attempt ${job.attemptsMade}.`, error);
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
  void updateApiProcessingStage(job.data.tenantId, job.data.documentId, "failed").catch((stageError: unknown) => {
    console.error(`Unable to record API extraction failure stage for ${job.id}.`, stageError);
  });
  void queueApiProcessingCallback(job.data.tenantId, job.data.documentId, "failed", {
    runId: job.data.runId,
    status: "failed",
  }).catch((callbackError: unknown) => {
    console.error(`Unable to send extraction failure callback for ${job.id}.`, callbackError);
  });
  void moveToDeadLetter(job, error.message).catch((deadLetterError: unknown) => {
    console.error(`Unable to record dead-letter job ${job.id}.`, deadLetterError);
  });
});
worker.on("error", (error) => console.error("Extraction worker error.", error));
folderWatchWorker.on("failed", (job, error) => {
  console.error(`Folder-watch polling job ${job?.id ?? "unknown"} failed.`, error);
});
folderWatchWorker.on("error", (error) => console.error("Folder-watch polling worker error.", error));
emailPollingWorker.on("failed", (job, error) => {
  console.error(`Inbound email polling job ${job?.id ?? "unknown"} failed.`, error);
});
emailPollingWorker.on("error", (error) => console.error("Inbound email polling worker error.", error));
apiProcessingWorker.on("failed", (job, error) => {
  if (!job) return;
  console.error(`Public API processing job ${job.id} failed on attempt ${job.attemptsMade}.`, error);
  if (job.attemptsMade < (job.opts.attempts ?? 1)) return;
  void updateApiProcessingStage(job.data.tenantId, job.data.documentId, "failed").catch((stageError: unknown) => {
    console.error(`Unable to record API processing failure stage for ${job.id}.`, stageError);
  });
  void queueApiProcessingCallback(job.data.tenantId, job.data.documentId, "failed", {
    status: "failed",
  }).catch((callbackError: unknown) => {
    console.error(`Unable to send API processing failure callback for ${job.id}.`, callbackError);
  });
});
apiProcessingWorker.on("error", (error) => console.error("Public API processing worker error.", error));
apiProcessingCallbackWorker.on("failed", (job, error) => {
  if (!job) return;
  console.error(`Public API callback job ${job.id} failed on attempt ${job.attemptsMade}.`, error);
});
apiProcessingCallbackWorker.on("error", (error) => console.error("Public API callback worker error.", error));

async function shutdown(signal: string) {
  console.info(`Shutting down extraction worker after ${signal}.`);
  await worker.close();
  await apiProcessingWorker.close();
  await apiProcessingCallbackWorker.close();
  await deliveryWorker.close();
  await connectionHealthWorker.close();
  await emailRetentionWorker.close();
  await emailPollingWorker.close();
  await folderWatchWorker.close();
  await getDeadLetterQueue().close();
  await closeConnectionHealthQueue();
  await closeEmailRetentionQueue();
  await closeEmailPollingQueue();
  await closeFolderWatchQueue();
  await closeApiProcessingQueue();
  await closeApiProcessingCallbackQueue();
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
