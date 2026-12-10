import "dotenv/config";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { integrationSuite } from "../integration-suite";
import { z } from "zod";
import { ConnectorRegistry } from "../../src/connectors/registry";
import { encryptConnectionSecrets } from "../../src/connectors/tenant-key-store";
import { withTenant } from "../../src/db";
import {
  auditEvents,
  connections,
  deliveries,
  deliveryEvents,
  documents,
  extractedFields,
  extractionRuns,
  lookupEntries,
  lookupTables,
  mappings,
  templates,
} from "../../src/db/schema";
import { closeRedisConnection } from "../../src/queue/connection";
import {
  closeDeliveryQueues,
  getDeliveryQueue,
  makeDeliveryIdempotencyKey,
} from "../../src/queue/delivery";
import { enqueueApprovedRunDeliveries } from "../../src/connectors/triggers";
import { processDelivery } from "../../worker/process-delivery";
import type { Connector } from "../../src/connectors/types";

vi.mock("server-only", () => ({}));

const appUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;
const integration = Boolean(appUrl && adminUrl && process.env.REDIS_URL && process.env.SECRET_MASTER_KEY);
const owner = integration ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantId = randomUUID();
const documentId = randomUUID();
const failedDocumentId = randomUUID();
const templateId = randomUUID();
const runId = randomUUID();
const failedRunId = randomUUID();
const connectionId = randomUUID();
const mappingId = randomUUID();
const lookupTableId = randomUUID();
const successDeliveryId = randomUUID();
const failedDeliveryId = randomUUID();
const uniqueSuffix = randomUUID();
const token = "delivery-test-secret-123";
const connectorCalls = vi.fn();
let failConnector = false;
let returnNonRetryable = false;

const connector: Connector<{ endpoint: string; token: string }> = {
  id: "mock",
  name: "Mock delivery",
  category: "test",
  authType: "apiKey",
  configSchema: z.object({ endpoint: z.url(), token: z.string() }),
  async test() {
    return { status: "ok" };
  },
  async dryRun() {
    return { supported: true };
  },
  async deliver(payload, config, context) {
    connectorCalls(payload, config, context);
    if (failConnector) throw new Error(`Upstream request failed using ${config.token}`);
    if (returnNonRetryable) {
      return { status: "failed", response: { reason: "rejected" }, retryable: false };
    }
    return {
      status: "delivered",
      externalId: "mock-123",
      response: { authorization: `Bearer ${config.token}`, ok: true },
      retryable: false,
    };
  },
};

const registry = new ConnectorRegistry([{ id: "mock", load: async () => connector }]);

integrationSuite("connector delivery processing", integration, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured.");
    await owner`insert into tenants (id, name, slug)
      values (${tenantId}, 'Delivery worker test', ${`delivery-worker-${uniqueSuffix}`})`;
    const encryptedSecrets = await encryptConnectionSecrets(tenantId, connectionId, { token });
    await withTenant(tenantId, async (tx) => {
      await tx.insert(documents).values([
        {
          id: documentId,
          tenantId,
          name: "delivery.pdf",
          status: "approved",
          storageKey: `${tenantId}/${documentId}`,
          sha256: "c".repeat(64),
        },
        {
          id: failedDocumentId,
          tenantId,
          name: "failed-delivery.pdf",
          status: "approved",
          storageKey: `${tenantId}/${failedDocumentId}`,
          sha256: "d".repeat(64),
        },
      ]);
      await tx.insert(templates).values({
        id: templateId,
        tenantId,
        key: `delivery-${uniqueSuffix}`,
        version: 1,
        jsonSchema: {},
      });
      await tx.insert(extractionRuns).values([
        {
          id: runId,
          tenantId,
          documentId,
          templateId,
          templateVersion: 1,
          provider: "test",
          model: "test",
          promptVersion: "test",
          status: "approved",
        },
        {
          id: failedRunId,
          tenantId,
          documentId: failedDocumentId,
          templateId,
          templateVersion: 1,
          provider: "test",
          model: "test",
          promptVersion: "test",
          status: "approved",
        },
      ]);
      await tx.insert(extractedFields).values([
        { tenantId, runId, path: "total", value: 42 },
        { tenantId, runId, path: "vendor", value: "ACME" },
        { tenantId, runId: failedRunId, path: "total", value: 84 },
        { tenantId, runId: failedRunId, path: "vendor", value: "ACME" },
      ]);
      await tx.insert(lookupTables).values({
        id: lookupTableId,
        tenantId,
        name: "delivery-worker-test",
      });
      await tx.insert(lookupEntries).values({
        tenantId,
        lookupTableId,
        key: "ACME",
        value: "supplies",
      });
      await tx.insert(connections).values({
        id: connectionId,
        tenantId,
        connectorId: "mock",
        name: "Mock destination",
        config: { endpoint: "https://example.test" },
        encryptedSecrets,
      });
      await tx.insert(mappings).values({
        id: mappingId,
        tenantId,
        templateId,
        templateVersion: 1,
        connectionId,
        version: 1,
        rules: [
          {
            sourcePath: "total",
            destinationPath: "amount",
            transform: { type: "round", decimals: 0, mode: "round" },
          },
          {
            sourcePath: "vendor",
            destinationPath: "vendor_category",
            transform: {
              type: "lookup",
              tableId: lookupTableId,
              defaultValue: "other",
            },
          },
        ],
        status: "active",
      });
      await tx.insert(deliveries).values([
        {
          id: successDeliveryId,
          tenantId,
          runId,
          connectionId,
          mappingId,
          mappingVersion: 1,
          idempotencyKey: makeDeliveryIdempotencyKey(tenantId, runId, connectionId, 1),
        },
        {
          id: failedDeliveryId,
          tenantId,
          runId: failedRunId,
          connectionId,
          mappingId,
          mappingVersion: 1,
          idempotencyKey: makeDeliveryIdempotencyKey(tenantId, failedRunId, connectionId, 1),
        },
      ]);
    });
  });

  afterAll(async () => {
    if (owner) {
      await owner`delete from tenants where id = ${tenantId}`;
      await owner.end();
    }
    await closeDeliveryQueues();
    await closeRedisConnection();
  });

  it("enqueues active mappings only after approval and deduplicates the queue job", async () => {
    const first = await enqueueApprovedRunDeliveries(tenantId, runId);
    expect(first).toMatchObject({
      state: "ready",
      deliveries: [{
        connectionId,
        deliveryId: successDeliveryId,
        enqueued: true,
      }],
    });
    const queueJob = await getDeliveryQueue().getJob(`delivery-${successDeliveryId}`);
    expect(queueJob?.data).toEqual({ tenantId, deliveryId: successDeliveryId });

    const duplicate = await enqueueApprovedRunDeliveries(tenantId, runId);
    expect(duplicate).toMatchObject({
      state: "ready",
      deliveries: [{ deliveryId: successDeliveryId, enqueued: false }],
    });
    await queueJob?.remove();
  });

  it("delivers with a stable idempotency key and stores redacted snapshots", async () => {
    connectorCalls.mockClear();
    failConnector = false;
    const job = { data: { tenantId, deliveryId: successDeliveryId }, attemptsMade: 0, opts: { attempts: 3 } };
    await expect(processDelivery(job, registry)).resolves.toMatchObject({ status: "delivered" });
    await expect(processDelivery(job, registry)).resolves.toEqual({ status: "delivered", duplicate: true });
    expect(connectorCalls).toHaveBeenCalledOnce();
    expect(connectorCalls.mock.calls[0]?.[2]).toMatchObject({
      idempotencyKey: makeDeliveryIdempotencyKey(tenantId, runId, connectionId, 1),
      tenantId,
      attempt: 1,
    });
    expect(connectorCalls.mock.calls[0]?.[0]).toMatchObject({
      fields: { amount: 42, vendor_category: "supplies" },
    });

    const [persisted] = await withTenant(tenantId, (tx) =>
      tx.select().from(deliveries).where(eq(deliveries.id, successDeliveryId)),
    );
    expect(persisted?.status).toBe("delivered");
    expect(JSON.stringify(persisted?.requestSnapshot)).not.toContain(token);
    expect(JSON.stringify(persisted?.responseSnapshot)).not.toContain(token);
    const [event] = await withTenant(tenantId, (tx) =>
      tx.select().from(deliveryEvents).where(eq(deliveryEvents.deliveryId, successDeliveryId)),
    );
    expect(event?.status).toBe("delivered");
    const [audit] = await withTenant(tenantId, (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.entityId, successDeliveryId)),
    );
    expect(audit?.action).toBe("delivery.delivered");
  });

  it("redacts connector errors and opens a circuit after consecutive failures", async () => {
    failConnector = true;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(processDelivery({
        data: { tenantId, deliveryId: failedDeliveryId },
        attemptsMade: attempt,
        opts: { attempts: 8 },
      }, registry)).rejects.toThrow("[REDACTED]");
    }
    const [connection] = await withTenant(tenantId, (tx) =>
      tx.select().from(connections).where(eq(connections.id, connectionId)),
    );
    expect(connection?.consecutiveFailures).toBe(5);
    expect(connection?.status).toBe("paused");
    expect(connection?.circuitOpenUntil?.getTime()).toBeGreaterThan(Date.now());

    const [failedDelivery] = await withTenant(tenantId, (tx) =>
      tx.select().from(deliveries).where(eq(deliveries.id, failedDeliveryId)),
    );
    expect(failedDelivery?.status).toBe("failed");
    expect(failedDelivery?.errorMessage).not.toContain(token);
    expect(failedDelivery?.errorMessage).toContain("[REDACTED]");

    await withTenant(tenantId, (tx) => tx.update(connections).set({
      circuitOpenUntil: new Date(Date.now() - 1_000),
      status: "active",
    }).where(eq(connections.id, connectionId)));
    failConnector = false;
    returnNonRetryable = true;
    const deadNotifier = vi.fn().mockResolvedValue(undefined);
    await expect(processDelivery({
      data: { tenantId, deliveryId: failedDeliveryId },
      attemptsMade: 5,
      opts: { attempts: 8 },
    }, registry, deadNotifier)).resolves.toEqual({ status: "dead", duplicate: false });
    expect(deadNotifier).toHaveBeenCalledOnce();
    expect(deadNotifier).toHaveBeenCalledWith(tenantId, failedDeliveryId);
    const [deadDelivery] = await withTenant(tenantId, (tx) =>
      tx.select().from(deliveries).where(eq(deliveries.id, failedDeliveryId)),
    );
    expect(deadDelivery?.status).toBe("dead");
    expect(deadDelivery?.errorCode).toBe("DESTINATION_REJECTED");
  });
});
