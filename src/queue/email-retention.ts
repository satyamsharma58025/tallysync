import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const EMAIL_RETENTION_QUEUE_NAME = "inbound-email-retention";

export interface EmailRetentionJobData {
  tenantId: string;
}

let emailRetentionQueue: Queue<EmailRetentionJobData> | undefined;

export function getEmailRetentionQueue() {
  emailRetentionQueue ??= new Queue<EmailRetentionJobData>(EMAIL_RETENTION_QUEUE_NAME, {
    connection: getRedisConnection(),
  });
  return emailRetentionQueue;
}

export async function scheduleEmailRetention(tenantId: string) {
  return getEmailRetentionQueue().upsertJobScheduler(
    `email-retention-${tenantId}`,
    { pattern: "0 3 * * *" },
    {
      name: "purge-expired-inbound-email",
      data: { tenantId },
      opts: { removeOnComplete: true, removeOnFail: 10 },
    },
  );
}

export async function closeEmailRetentionQueue() {
  await emailRetentionQueue?.close();
  emailRetentionQueue = undefined;
}
