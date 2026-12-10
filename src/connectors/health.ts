import "server-only";
import { createTransport } from "nodemailer";
import { and, eq, inArray } from "drizzle-orm";
import { env } from "../env";
import { withTenant } from "../db";
import { auditEvents, connections, memberships, users } from "../db/schema";
import { decryptConnectionSecrets } from "./tenant-key-store";
import { connectorRegistry } from "./index";
import { getConnectorErrorCode, getConnectorErrorPresentation } from "./errors";
import { evaluateConnectionHealth } from "./health-state";

export async function testConnectionHealth(
  tenantId: string,
  connectionId: string,
  actorId?: string,
) {
  const [connection] = await withTenant(tenantId, (tx) =>
    tx.select({
      id: connections.id,
      connectorId: connections.connectorId,
      name: connections.name,
      config: connections.config,
      encryptedSecrets: connections.encryptedSecrets,
    }).from(connections).where(and(
      eq(connections.id, connectionId),
      eq(connections.tenantId, tenantId),
    )).limit(1),
  );
  if (!connection) return { state: "not_found" as const };

  let ok = false;
  let errorCode: string | null = null;
  try {
    const connector = await connectorRegistry.get(connection.connectorId);
    const secrets = await decryptConnectionSecrets(
      tenantId,
      connectionId,
      connection.encryptedSecrets,
    );
    const configResult = connector.configSchema.safeParse({
      ...(typeof connection.config === "object" && connection.config !== null
        ? connection.config
        : {}),
      ...secrets,
    });
    if (!configResult.success) {
      errorCode = "INVALID_CREDENTIALS";
    } else {
      const result = await connector.test(configResult.data);
      ok = result.status === "ok";
      if (!ok) errorCode = "NETWORK_ERROR";
    }
  } catch (error) {
    errorCode = getConnectorErrorCode(error);
  }

  const updated = await withTenant(tenantId, async (tx) => {
    const [current] = await tx.select({
      status: connections.status,
      consecutiveFailures: connections.consecutiveFailures,
    }).from(connections).where(and(
      eq(connections.id, connectionId),
      eq(connections.tenantId, tenantId),
    )).for("update").limit(1);
    if (!current) return { state: "not_found" as const };

    const health = evaluateConnectionHealth(
      current.status,
      current.consecutiveFailures,
      ok,
    );
    const failures = health.failures;
    const paused = health.status === "paused";
    const nextStatus = health.status;
    const testedAt = new Date();
    await tx.update(connections).set({
      lastTestedAt: testedAt,
      consecutiveFailures: failures,
      circuitOpenUntil: paused
        ? new Date(testedAt.getTime() + 60 * 60 * 1_000)
        : ok ? null : undefined,
      status: nextStatus,
    }).where(eq(connections.id, connectionId));
    await tx.insert(auditEvents).values({
      tenantId,
      actor: actorId,
      action: paused && current.status !== "paused"
        ? "connection.health_paused"
        : "connection.health_checked",
      entityType: "connection",
      entityId: connectionId,
      payload: { ok, failures, errorCode, connectionName: connection.name },
    });
    const recipients = !ok && health.shouldNotify
      ? await tx.select({ email: users.email }).from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(
          eq(memberships.tenantId, tenantId),
          inArray(memberships.role, ["owner", "admin"]),
        ))
      : [];
    return {
      state: "tested" as const,
      ok,
      status: nextStatus,
      failures,
      errorCode,
      testedAt,
      recipients: recipients.map(({ email }) => email).filter((email): email is string => Boolean(email)),
      shouldNotify: recipients.length > 0 && health.shouldNotify,
    };
  });
  if (updated.state === "not_found") return updated;

  let notificationError: string | undefined;
  if (updated.shouldNotify && env.SMTP_HOST && env.SMTP_FROM) {
    try {
      const error = updated.errorCode
        ? getConnectorErrorPresentation(updated.errorCode)
        : undefined;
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
          to: updated.recipients,
          subject: "A destination connection needs attention",
          text: [
            "A configured destination connection failed its health check.",
            error ? `Cause: ${error.cause}` : "",
            error ? `Fix: ${error.fix}` : "",
            "Review the connection in your TallySync workspace.",
          ].filter(Boolean).join("\n\n"),
        });
      } finally {
        transport.close();
      }
    } catch (error) {
      console.error("Unable to send a connection health notification.", error);
      notificationError = "The health check was recorded, but its email notification could not be sent.";
    }
  }

  return {
    state: "tested" as const,
    ok: updated.ok,
    status: updated.status,
    consecutiveFailures: updated.failures,
    testedAt: updated.testedAt.toISOString(),
    error: updated.errorCode ? getConnectorErrorPresentation(updated.errorCode) : null,
    notificationError,
  };
}
