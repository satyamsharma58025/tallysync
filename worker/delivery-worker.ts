import { Worker, type Job } from "bullmq";
import { and, eq } from "drizzle-orm";
import { withTenant } from "../src/db";
import { auditEvents, deliveries, deliveryEvents } from "../src/db/schema";
import { getRedisConnection } from "../src/queue/connection";
import {
  DELIVERY_ATTEMPTS,
  DELIVERY_BACKOFF_BASE_MS,
  DELIVERY_QUEUE_NAME,
  getDeliveryDeadLetterQueue,
  jitteredExponentialDelay,
  type DeliveryJobData,
} from "../src/queue/delivery";
import { processDelivery } from "./process-delivery";

async function moveToDeadLetter(job: Job<DeliveryJobData>) {
  const [delivery] = await withTenant(job.data.tenantId, async (tx) => {
    const [existing] = await tx.select({
      status: deliveries.status,
      attempts: deliveries.attempts,
    })
      .from(deliveries)
      .where(and(
        eq(deliveries.id, job.data.deliveryId),
        eq(deliveries.tenantId, job.data.tenantId),
      ))
      .limit(1);
    if (!existing) throw new Error("Unable to find delivery for dead-letter handling.");
    if (existing.status !== "dead") {
      await tx.update(deliveries).set({
        status: "dead",
        errorCode: "RetryLimitExceeded",
        errorMessage: "Delivery exhausted its retry attempts.",
        nextRetryAt: null,
        updatedAt: new Date(),
      }).where(eq(deliveries.id, job.data.deliveryId));
      await tx.insert(deliveryEvents).values({
        tenantId: job.data.tenantId,
        deliveryId: job.data.deliveryId,
        attempt: job.attemptsMade,
        status: "dead",
        errorCode: "RetryLimitExceeded",
        errorMessage: "Delivery exhausted its retry attempts.",
      });
      await tx.insert(auditEvents).values({
        tenantId: job.data.tenantId,
        action: "delivery.dead",
        entityType: "delivery",
        entityId: job.data.deliveryId,
        payload: { attempts: job.attemptsMade },
      });
    }
    return [{ status: "dead", attempts: existing.attempts }];
  });
  if (!delivery) throw new Error("Dead-letter state could not be persisted.");
  await getDeliveryDeadLetterQueue().add("failed-delivery", {
    ...job.data,
    attemptsMade: delivery.attempts,
    failureReason: "Delivery exhausted its retry attempts.",
    failedAt: new Date().toISOString(),
  }, {
    jobId: `dead-delivery-${job.data.deliveryId}`,
  });
}

export function createDeliveryWorker() {
  const worker = new Worker<DeliveryJobData>(
    DELIVERY_QUEUE_NAME,
    (job) => processDelivery(job),
    {
      connection: getRedisConnection(),
      concurrency: 8,
      settings: {
        backoffStrategy: (attemptsMade, type) => {
          if (type !== "delivery-exponential") return -1;
          return jitteredExponentialDelay(attemptsMade, DELIVERY_BACKOFF_BASE_MS);
        },
      },
    },
  );
  worker.on("ready", () => console.info("Connector delivery worker is ready."));
  worker.on("completed", (job, result) => {
    if (result?.status === "dead") {
      void moveToDeadLetter(job).catch((error: unknown) => {
        console.error(`Unable to record dead-letter delivery ${job.data.deliveryId}.`, error);
      });
      return;
    }
    console.info(`Delivery job ${job.id} completed.`);
  });
  worker.on("failed", (job, error) => {
    if (!job) return;
    console.error(`Delivery job ${job.id} failed (${error.name}).`);
    if (job.attemptsMade < (job.opts.attempts ?? DELIVERY_ATTEMPTS)) return;
    void moveToDeadLetter(job).catch((deadLetterError: unknown) => {
      console.error(`Unable to record dead-letter delivery ${job.data.deliveryId}.`, deadLetterError);
    });
  });
  worker.on("error", (error) => console.error("Connector delivery worker error.", error));
  return worker;
}
