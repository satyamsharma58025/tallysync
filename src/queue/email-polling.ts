import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const EMAIL_POLLING_QUEUE_NAME = "inbound-email-polling";

export interface EmailPollingJobData {
  tenantId: string;
}

let emailPollingQueue: Queue<EmailPollingJobData> | undefined;

export function getEmailPollingQueue() {
  emailPollingQueue ??= new Queue<EmailPollingJobData>(EMAIL_POLLING_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 5_000 },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: 100,
    },
  });
  return emailPollingQueue;
}

export async function scheduleEmailPolling(tenantId: string) {
  return getEmailPollingQueue().upsertJobScheduler(
    `email-polling-${tenantId}`,
    { pattern: "*/2 * * * *" },
    {
      name: "poll-inbound-email",
      data: { tenantId },
      opts: { removeOnComplete: true, removeOnFail: 10 },
    },
  );
}

export async function unscheduleEmailPolling(tenantId: string) {
  return getEmailPollingQueue().removeJobScheduler(`email-polling-${tenantId}`);
}

export async function closeEmailPollingQueue() {
  await emailPollingQueue?.close();
  emailPollingQueue = undefined;
}
