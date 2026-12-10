import { Queue } from "bullmq";
import { getRedisConnection } from "./connection";

export const CONNECTION_HEALTH_QUEUE_NAME = "connector-health-checks";

export interface ConnectionHealthJobData {
  tenantId: string;
  connectionId: string;
}

let connectionHealthQueue: Queue<ConnectionHealthJobData> | undefined;

export function getConnectionHealthQueue() {
  connectionHealthQueue ??= new Queue<ConnectionHealthJobData>(CONNECTION_HEALTH_QUEUE_NAME, {
    connection: getRedisConnection(),
  });
  return connectionHealthQueue;
}

export async function scheduleConnectionHealthCheck(
  tenantId: string,
  connectionId: string,
) {
  return getConnectionHealthQueue().upsertJobScheduler(
    `connection-health-${connectionId}`,
    { pattern: "0 */6 * * *" },
    {
      name: "test-connection",
      data: { tenantId, connectionId },
      opts: { removeOnComplete: true, removeOnFail: 10 },
    },
  );
}

export async function closeConnectionHealthQueue() {
  await connectionHealthQueue?.close();
  connectionHealthQueue = undefined;
}
