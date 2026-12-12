import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const FOLDER_WATCH_QUEUE_NAME = "folder-watch-polling";

export interface FolderWatchPollJobData {
  tenantId: string;
}

let folderWatchQueue: Queue<FolderWatchPollJobData> | undefined;

export function getFolderWatchQueue() {
  folderWatchQueue ??= new Queue<FolderWatchPollJobData>(FOLDER_WATCH_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: 100,
    },
  });
  return folderWatchQueue;
}

export async function scheduleFolderWatchPolling(tenantId: string) {
  return getFolderWatchQueue().upsertJobScheduler(
    `folder-watch-poll-${tenantId}`,
    { pattern: "*/2 * * * *" },
    {
      name: "poll-tenant-folder-watches",
      data: { tenantId },
      opts: { removeOnComplete: true, removeOnFail: 10 },
    },
  );
}

export async function unscheduleFolderWatchPolling(tenantId: string) {
  return getFolderWatchQueue().removeJobScheduler(`folder-watch-poll-${tenantId}`);
}

export async function closeFolderWatchQueue() {
  await folderWatchQueue?.close();
  folderWatchQueue = undefined;
}
