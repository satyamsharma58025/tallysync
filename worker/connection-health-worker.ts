import { Worker } from "bullmq";
import { getRedisConnection } from "../src/queue/connection";
import {
  CONNECTION_HEALTH_QUEUE_NAME,
  type ConnectionHealthJobData,
} from "../src/queue/connection-health";
import { testConnectionHealth } from "../src/connectors/health";

export function createConnectionHealthWorker() {
  const worker = new Worker<ConnectionHealthJobData>(
    CONNECTION_HEALTH_QUEUE_NAME,
    async (job) => {
      const result = await testConnectionHealth(job.data.tenantId, job.data.connectionId);
      if (result.state === "not_found") {
        console.info(`Health check skipped for removed connection ${job.data.connectionId}.`);
        return result;
      }
      console.info(
        `Connection health check ${result.ok ? "passed" : "failed"} for ${job.data.connectionId}.`,
      );
      return result;
    },
    {
      connection: getRedisConnection(),
      concurrency: 4,
    },
  );
  worker.on("error", (error) => console.error("Connection health worker error.", error));
  return worker;
}
