import { and, eq, inArray } from "drizzle-orm";
import { createTransport } from "nodemailer";
import {
  auditEvents,
  connections,
  deliveries,
  deliveryEvents,
  extractedFields,
  lookupEntries,
  lookupTables as lookupTablesTable,
  memberships,
  mappings,
  users,
} from "../src/db/schema";
import { withTenant } from "../src/db";
import { env } from "../src/env";
import { connectorRegistry } from "../src/connectors";
import {
  ConnectorError,
  getConnectorErrorCode,
  getConnectorErrorPresentation,
} from "../src/connectors/errors";
import { executeMappingRules, getMappingLookupTableIds } from "../src/connectors/mapping-transform";
import { decryptConnectionSecrets } from "../src/connectors/tenant-key-store";
import { redactSensitiveValues } from "../src/connectors/secrets";
import { withConnectionDeliveryLimit } from "../src/queue/delivery-limits";
import { jitteredExponentialDelay } from "../src/queue/delivery";
import type { DeliveryJobData } from "../src/queue/delivery";

const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_COOLDOWN_MS = 60_000;

export class DeliveryCircuitOpenError extends ConnectorError {
  constructor(readonly retryAt: Date) {
    super("CIRCUIT_OPEN", `Connector circuit is open until ${retryAt.toISOString()}.`, true);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactMessage(message: string, secrets: string[]) {
  return secrets.reduce((redacted, secret) => (
    secret ? redacted.replaceAll(secret, "[REDACTED]") : redacted
  ), message);
}

async function notifyDeliveryDead(tenantId: string, deliveryId: string) {
  if (!env.SMTP_HOST || !env.SMTP_FROM) return;
  const notification = await withTenant(tenantId, async (tx) => {
    const [delivery] = await tx.select({
      connectionName: connections.name,
      errorCode: deliveries.errorCode,
    }).from(deliveries).innerJoin(connections, and(
      eq(connections.id, deliveries.connectionId),
      eq(connections.tenantId, deliveries.tenantId),
    )).where(and(
      eq(deliveries.id, deliveryId),
      eq(deliveries.tenantId, tenantId),
    )).limit(1);
    if (!delivery) return undefined;
    const recipients = await tx.select({ email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(
        eq(memberships.tenantId, tenantId),
        inArray(memberships.role, ["owner", "admin"]),
      ));
    return {
      ...delivery,
      recipients: recipients.map(({ email }) => email)
        .filter((email): email is string => Boolean(email)),
    };
  });
  if (!notification?.recipients.length) return;

  const error = getConnectorErrorPresentation(notification.errorCode);
  const transport = createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT ?? 587,
    ...(env.SMTP_USER && env.SMTP_PASSWORD
      ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }
      : {}),
  });
  try {
    await transport.sendMail({
      from: env.SMTP_FROM,
      to: notification.recipients,
      subject: "A delivery needs attention",
      text: [
        `A delivery to "${notification.connectionName}" could not be completed after its final attempt.`,
        `Cause: ${error.cause}`,
        `Fix: ${error.fix}`,
        "Review the delivery in your workspace.",
      ].join("\n\n"),
    });
  } finally {
    transport.close();
  }
}

async function persistAttemptFailure(
  job: { data: DeliveryJobData; attemptsMade: number; opts: { attempts?: number } },
  error: unknown,
  secrets: string[],
  connectionId: string,
  terminal = false,
  deadNotifier: typeof notifyDeliveryDead = notifyDeliveryDead,
) {
  const tenantId = job.data.tenantId;
  const retryAtAttempt = job.attemptsMade + 1;
  const finalAttempt = terminal || retryAtAttempt >= (job.opts.attempts ?? 1);
  const retryAt = finalAttempt
    ? null
    : new Date(Date.now() + jitteredExponentialDelay(retryAtAttempt));
  const isCircuitOpen = error instanceof DeliveryCircuitOpenError;
  const code = getConnectorErrorCode(error);
  const message = redactMessage(
    error instanceof Error ? error.message : "Connector delivery failed.",
    secrets,
  ).slice(0, 2_000);

  await withTenant(tenantId, async (tx) => {
    const [currentConnection] = await tx.select({
      consecutiveFailures: connections.consecutiveFailures,
    }).from(connections).where(eq(connections.id, connectionId)).limit(1);
    if (!currentConnection) throw new Error("Delivery connection disappeared during processing.");

    const nextFailureCount = isCircuitOpen
      ? currentConnection.consecutiveFailures
      : currentConnection.consecutiveFailures + 1;
    const circuitOpenUntil = nextFailureCount >= CIRCUIT_FAILURE_THRESHOLD
      ? new Date(Date.now() + CIRCUIT_COOLDOWN_MS)
      : null;
    const status = finalAttempt ? "dead" : "failed";
    await tx.update(deliveries).set({
      status,
      attempts: retryAtAttempt,
      errorCode: code,
      errorMessage: message,
      nextRetryAt: retryAt,
      updatedAt: new Date(),
    }).where(eq(deliveries.id, job.data.deliveryId));
    if (!isCircuitOpen && code !== "INVALID_MAPPING") {
      await tx.update(connections).set({
        consecutiveFailures: nextFailureCount,
        circuitOpenUntil,
        status: circuitOpenUntil ? "paused" : "active",
      }).where(eq(connections.id, connectionId));
    }
    await tx.insert(deliveryEvents).values({
      tenantId,
      deliveryId: job.data.deliveryId,
      attempt: retryAtAttempt,
      status,
      errorCode: code,
      errorMessage: message,
    });
    await tx.insert(auditEvents).values({
      tenantId,
      action: finalAttempt ? "delivery.dead" : "delivery.failed",
      entityType: "delivery",
      entityId: job.data.deliveryId,
      payload: { attempt: retryAtAttempt, errorCode: code, retryAt },
    });
  });
  if (finalAttempt) {
    try {
      await deadNotifier(tenantId, job.data.deliveryId);
    } catch (notificationError) {
      console.error(
        "Unable to send a dead-delivery notification.",
        notificationError instanceof Error ? notificationError.name : "Unknown error",
      );
    }
  }
}

export async function processDelivery(
  job: { data: DeliveryJobData; attemptsMade: number; opts: { attempts?: number } },
  registry = connectorRegistry,
  deadNotifier: typeof notifyDeliveryDead = notifyDeliveryDead,
) {
  const { tenantId, deliveryId } = job.data;
  const [delivery] = await withTenant(tenantId, (tx) =>
    tx.select({
      id: deliveries.id,
      status: deliveries.status,
      idempotencyKey: deliveries.idempotencyKey,
      runId: deliveries.runId,
      mappingVersion: deliveries.mappingVersion,
      requestSnapshot: deliveries.requestSnapshot,
      connectionId: connections.id,
      connectorId: connections.connectorId,
      config: connections.config,
      encryptedSecrets: connections.encryptedSecrets,
      maxConcurrent: connections.maxConcurrent,
      rateLimitPerMinute: connections.rateLimitPerMinute,
      consecutiveFailures: connections.consecutiveFailures,
      circuitOpenUntil: connections.circuitOpenUntil,
      mappingRules: mappings.rules,
    }).from(deliveries)
      .innerJoin(connections, and(
        eq(connections.id, deliveries.connectionId),
        eq(connections.tenantId, deliveries.tenantId),
      ))
      .innerJoin(mappings, and(
        eq(mappings.id, deliveries.mappingId),
        eq(mappings.tenantId, deliveries.tenantId),
        eq(mappings.version, deliveries.mappingVersion),
      ))
      .where(and(
        eq(deliveries.id, deliveryId),
        eq(deliveries.tenantId, tenantId),
      ))
      .limit(1),
  );
  if (!delivery) throw new Error("Delivery job references unavailable tenant data.");
  if (delivery.status === "delivered") return { status: "delivered", duplicate: true };
  if (delivery.circuitOpenUntil && delivery.circuitOpenUntil > new Date()) {
    const error = new DeliveryCircuitOpenError(delivery.circuitOpenUntil);
    await persistAttemptFailure(job, error, [], delivery.connectionId, false, deadNotifier);
    throw error;
  }

  const connector = await registry.get(delivery.connectorId);
  if (!isRecord(delivery.config)) throw new Error("Saved connector configuration is invalid.");
  const secrets = await decryptConnectionSecrets(tenantId, delivery.connectionId, delivery.encryptedSecrets);
  const configResult = connector.configSchema.safeParse({ ...delivery.config, ...secrets });
  if (!configResult.success || !isRecord(configResult.data)) {
    throw new Error("Saved connector configuration is invalid.");
  }
  const connectorConfig = configResult.data;
  const fields = await withTenant(tenantId, (tx) =>
    tx.select({ path: extractedFields.path, value: extractedFields.value })
      .from(extractedFields)
      .where(and(
        eq(extractedFields.runId, delivery.runId),
        eq(extractedFields.tenantId, tenantId),
      )),
  );
  const sourceFields = Object.fromEntries(fields.map((field) => [field.path, field.value]));
  const attempt = job.attemptsMade + 1;
  let requestSnapshot: unknown;

  try {
    const lookupTableIds = getMappingLookupTableIds(delivery.mappingRules);
    const lookups = lookupTableIds.length
      ? await withTenant(tenantId, async (tx) => {
        const availableTables = await tx.select({ id: lookupTablesTable.id })
          .from(lookupTablesTable)
          .where(and(
            eq(lookupTablesTable.tenantId, tenantId),
            inArray(lookupTablesTable.id, lookupTableIds),
          ));
        if (availableTables.length !== lookupTableIds.length) return null;
        const rows = await tx.select({
          tableId: lookupEntries.lookupTableId,
          key: lookupEntries.key,
          value: lookupEntries.value,
        }).from(lookupEntries)
          .where(and(
            eq(lookupEntries.tenantId, tenantId),
            inArray(lookupEntries.lookupTableId, lookupTableIds),
          ));
        const entriesByTable = new Map<string, Array<{ key: string; value: unknown }>>();
        for (const row of rows) {
          const entries = entriesByTable.get(row.tableId) ?? [];
          entries.push({ key: row.key, value: row.value });
          entriesByTable.set(row.tableId, entries);
        }
        return Object.fromEntries(availableTables.map((table) => [
          table.id,
          Object.fromEntries((entriesByTable.get(table.id) ?? []).map((entry) => [
            entry.key,
            entry.value,
          ])),
        ]));
      })
      : {};
    if (!lookups) {
      throw new ConnectorError("INVALID_MAPPING", "A configured lookup table is unavailable.", false);
    }
    const mappedFields = executeMappingRules(
      sourceFields,
      delivery.mappingRules,
      lookups,
      connector.mappingTargetSchema,
    );
    const payload = {
      runId: delivery.runId,
      mappingVersion: delivery.mappingVersion,
      mappingRules: delivery.mappingRules,
      fields: mappedFields,
    };
    requestSnapshot = redactSensitiveValues(payload, Object.values(secrets));
    await withTenant(tenantId, (tx) => tx.update(deliveries).set({
      status: "sending",
      attempts: attempt,
      requestSnapshot,
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date(),
    }).where(eq(deliveries.id, deliveryId)));

    const result = await withConnectionDeliveryLimit(
      tenantId,
      delivery.connectionId,
      {
        maxConcurrent: delivery.maxConcurrent,
        rateLimitPerMinute: delivery.rateLimitPerMinute,
      },
      () => connector.deliver(payload, connectorConfig, {
        idempotencyKey: delivery.idempotencyKey,
        tenantId,
        attempt,
      }),
    );
    const responseSnapshot = redactSensitiveValues(result.response, Object.values(secrets));
    const isDelivered = result.status === "delivered";
    const terminalFailure = !isDelivered && !result.retryable;
    if (!isDelivered && !terminalFailure) {
      throw new ConnectorError(
        "SERVICE_UNAVAILABLE",
        "Connector reported a retryable delivery failure.",
        true,
      );
    }
    if (terminalFailure) {
      const error = new ConnectorError(
        "DESTINATION_REJECTED",
        "Connector rejected the delivery and will not retry.",
        false,
      );
      await persistAttemptFailure(
        job,
        error,
        Object.values(secrets),
        delivery.connectionId,
        true,
        deadNotifier,
      );
      return { status: "dead", duplicate: false };
    }
    const status = "delivered";
    await withTenant(tenantId, async (tx) => {
      await tx.update(deliveries).set({
        status,
        attempts: attempt,
        responseSnapshot,
        errorCode: null,
        errorMessage: null,
        nextRetryAt: null,
        updatedAt: new Date(),
      }).where(eq(deliveries.id, deliveryId));
      await tx.update(connections).set({
        consecutiveFailures: 0,
        circuitOpenUntil: null,
        status: "active",
      }).where(eq(connections.id, delivery.connectionId));
      await tx.insert(deliveryEvents).values({
        tenantId,
        deliveryId,
        attempt,
        status,
        requestSnapshot,
        responseSnapshot,
        errorCode: null,
        errorMessage: null,
      });
      await tx.insert(auditEvents).values({
        tenantId,
        action: isDelivered ? "delivery.delivered" : "delivery.dead",
        entityType: "delivery",
        entityId: deliveryId,
        payload: { attempt, externalId: result.externalId },
      });
    });
    return { status, duplicate: false };
  } catch (error) {
    const safeError = new ConnectorError(
      getConnectorErrorCode(error),
      redactMessage(
      error instanceof Error ? error.message : "Connector delivery failed.",
      Object.values(secrets),
      ),
      !(error instanceof ConnectorError) || error.retryable,
    );
    const terminal = error instanceof ConnectorError && !error.retryable;
    await persistAttemptFailure(job, safeError, [], delivery.connectionId, terminal, deadNotifier);
    if (terminal) return { status: "dead", duplicate: false };
    throw safeError;
  }
}
