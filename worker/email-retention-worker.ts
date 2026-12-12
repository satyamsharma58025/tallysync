import { Worker } from "bullmq";
import { and, eq, inArray, lte } from "drizzle-orm";
import { getRedisConnection } from "../src/queue/connection";
import { EMAIL_RETENTION_QUEUE_NAME, type EmailRetentionJobData } from "../src/queue/email-retention";
import { withTenant } from "../src/db";
import { inboundEmailEvents } from "../src/db/schema";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import { getObjectStorage } from "../src/storage/s3";

async function purgeExpiredInboundEmail(tenantId: string) {
  const expired = await withTenant(tenantId, (tx) =>
    tx.select({ id: inboundEmailEvents.id, rawStorageKey: inboundEmailEvents.rawStorageKey })
      .from(inboundEmailEvents).where(and(
        eq(inboundEmailEvents.tenantId, tenantId),
        lte(inboundEmailEvents.expiresAt, new Date()),
      )),
  );
  if (!expired.length) return;
  const storage = await getObjectStorage();
  const retainedIds: string[] = [];
  for (const event of expired) {
    try {
      await storage.client.send(new DeleteObjectCommand({
        Bucket: storage.bucket,
        Key: event.rawStorageKey,
      }));
      retainedIds.push(event.id);
    } catch (error) {
      console.error(`Unable to remove expired inbound email object for event ${event.id}.`, error);
    }
  }
  if (retainedIds.length) {
    await withTenant(tenantId, (tx) =>
      tx.delete(inboundEmailEvents).where(and(
        eq(inboundEmailEvents.tenantId, tenantId),
        inArray(inboundEmailEvents.id, retainedIds),
      )),
    );
  }
}

export function createEmailRetentionWorker() {
  const worker = new Worker<EmailRetentionJobData>(
    EMAIL_RETENTION_QUEUE_NAME,
    async (job) => purgeExpiredInboundEmail(job.data.tenantId),
    {
      connection: getRedisConnection(),
      concurrency: 2,
    },
  );
  worker.on("ready", () => console.info("Inbound email retention worker is ready."));
  worker.on("failed", (job, error) => {
    console.error(`Inbound email retention job ${job?.id ?? "unknown"} failed.`, error);
  });
  worker.on("error", (error) => console.error("Inbound email retention worker error.", error));
  return worker;
}
