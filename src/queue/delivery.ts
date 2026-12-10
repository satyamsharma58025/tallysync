import { createHash } from "node:crypto";
import { Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import { withTenant } from "../db";
import { auditEvents, deliveries, deliveryEvents } from "../db/schema";
import { getRedisConnection } from "./connection";

export const DELIVERY_QUEUE_NAME = "connector-deliveries";
export const DELIVERY_DEAD_LETTER_QUEUE_NAME = "connector-deliveries-dead-letter";
export const DELIVERY_ATTEMPTS = 8;
export const DELIVERY_BACKOFF_BASE_MS = 1_000;

export interface DeliveryJobData {
  tenantId: string;
  deliveryId: string;
}

export interface DeadLetterDeliveryData extends DeliveryJobData {
  attemptsMade: number;
  failureReason: string;
  failedAt: string;
}

interface RetainedDeliveryJob {
  getState(): Promise<string>;
  retry(state: "failed"): Promise<void>;
  remove(): Promise<void>;
}

interface DeliveryRetryQueue {
  getJob(jobId: string): Promise<RetainedDeliveryJob | undefined>;
  add(name: string, data: DeliveryJobData, options: { jobId: string }): Promise<unknown>;
}

let deliveryQueue: Queue<DeliveryJobData> | undefined;
let deadLetterQueue: Queue<DeadLetterDeliveryData> | undefined;

export function makeDeliveryIdempotencyKey(
  tenantId: string,
  runId: string,
  connectionId: string,
  mappingVersion: number,
) {
  return createHash("sha256")
    .update(`${tenantId}:${runId}:${connectionId}:${mappingVersion}`)
    .digest("hex");
}

export function jitteredExponentialDelay(
  attempt: number,
  baseMs = DELIVERY_BACKOFF_BASE_MS,
  random = Math.random,
) {
  const exponential = Math.min(baseMs * 2 ** Math.max(0, attempt - 1), 60 * 60 * 1_000);
  return Math.round(exponential * (0.5 + random() * 0.5));
}

export function getDeliveryQueue() {
  deliveryQueue ??= new Queue<DeliveryJobData>(DELIVERY_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: DELIVERY_ATTEMPTS,
      backoff: { type: "delivery-exponential", delay: DELIVERY_BACKOFF_BASE_MS },
      removeOnComplete: { age: 86_400, count: 10_000 },
      removeOnFail: false,
    },
  });
  return deliveryQueue;
}

export function getDeliveryDeadLetterQueue() {
  deadLetterQueue ??= new Queue<DeadLetterDeliveryData>(DELIVERY_DEAD_LETTER_QUEUE_NAME, {
    connection: getRedisConnection(),
    defaultJobOptions: { removeOnComplete: false, removeOnFail: false },
  });
  return deadLetterQueue;
}

export async function retryOrRequeueDeliveryJob(
  queue: DeliveryRetryQueue,
  tenantId: string,
  deliveryId: string,
) {
  const jobId = `delivery-${deliveryId}`;
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === "failed") {
      await existing.retry("failed");
      return;
    }
    if (["waiting", "delayed", "active", "waiting-children", "prioritized", "paused"].includes(state)) {
      return;
    }
    await existing.remove();
  }
  await queue.add("deliver", { tenantId, deliveryId }, { jobId });
}

export async function retryDeliveryJob(tenantId: string, deliveryId: string) {
  return retryOrRequeueDeliveryJob(getDeliveryQueue(), tenantId, deliveryId);
}

export async function enqueueDelivery(
  tenantId: string,
  input: {
    runId: string;
    connectionId: string;
    mappingId: string;
    mappingVersion: number;
  },
) {
  const idempotencyKey = makeDeliveryIdempotencyKey(
    tenantId,
    input.runId,
    input.connectionId,
    input.mappingVersion,
  );
  const delivery = await withTenant(tenantId, async (tx) => {
    const [inserted] = await tx.insert(deliveries).values({
      tenantId,
      runId: input.runId,
      connectionId: input.connectionId,
      mappingId: input.mappingId,
      mappingVersion: input.mappingVersion,
      idempotencyKey,
    }).onConflictDoNothing({
      target: [
        deliveries.tenantId,
        deliveries.runId,
        deliveries.connectionId,
        deliveries.mappingVersion,
      ],
    }).returning();
    if (inserted) {
      await tx.insert(deliveryEvents).values({
        tenantId,
        deliveryId: inserted.id,
        attempt: 0,
        status: "queued",
      });
      await tx.insert(auditEvents).values({
        tenantId,
        action: "delivery.queued",
        entityType: "delivery",
        entityId: inserted.id,
        payload: {
          runId: input.runId,
          connectionId: input.connectionId,
          mappingId: input.mappingId,
          mappingVersion: input.mappingVersion,
        },
      });
      return inserted;
    }
    const [existing] = await tx.select().from(deliveries).where(and(
      eq(deliveries.tenantId, tenantId),
      eq(deliveries.runId, input.runId),
      eq(deliveries.connectionId, input.connectionId),
      eq(deliveries.mappingVersion, input.mappingVersion),
    )).limit(1);
    if (!existing) throw new Error("Unable to create or locate the idempotent delivery.");
    return existing;
  });

  if (delivery.status !== "queued") return { delivery, enqueued: false };
  const queue = getDeliveryQueue();
  const jobId = `delivery-${delivery.id}`;
  if (await queue.getJob(jobId)) return { delivery, enqueued: false };
  await queue.add("deliver", { tenantId, deliveryId: delivery.id }, { jobId });
  return { delivery, enqueued: true };
}

export async function closeDeliveryQueues() {
  await Promise.all([
    deliveryQueue?.close(),
    deadLetterQueue?.close(),
  ]);
  deliveryQueue = undefined;
  deadLetterQueue = undefined;
}
