import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { splitConnectorSecrets } from "@/connectors/config";
import { connectorConfigJsonSchema } from "@/connectors/types";
import {
  decryptConnectionSecrets,
  encryptConnectionSecrets,
} from "@/connectors/tenant-key-store";
import { withTenant } from "@/db";
import { auditEvents, connections } from "@/db/schema";

const requestSchema = z.object({
  secrets: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,119}$/), z.string().trim().min(1).max(8_192))
    .refine((secrets) => Object.keys(secrets).length > 0),
}).strict();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type RouteContext = { params: Promise<{ connectionId: string }> };

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    const { connectionId } = await params;
    if (!z.uuid().safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }

    const body = await request.json().catch(() => undefined);
    const parsedBody = requestSchema.safeParse(body);
    if (!parsedBody.success) {
      return Response.json({ error: "Provide at least one valid replacement secret." }, { status: 400 });
    }

    const [connection] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        connectorId: connections.connectorId,
        config: connections.config,
        encryptedSecrets: connections.encryptedSecrets,
      }).from(connections).where(and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, actor.tenantId),
      )).limit(1),
    );
    if (!connection) return Response.json({ error: "Connection not found." }, { status: 404 });

    const connector = await connectorRegistry.get(connection.connectorId);
    const configSchema = connectorConfigJsonSchema(connector);
    const properties = isRecord(configSchema.properties) ? configSchema.properties : {};
    const secretFields = new Set(Object.entries(properties)
      .filter(([, property]) => isRecord(property) && property.writeOnly === true)
      .map(([name]) => name));
    const replacements = parsedBody.data.secrets;
    if (Object.keys(replacements).some((name) => !secretFields.has(name))) {
      return Response.json({ error: "Only connector secret fields can be rotated." }, { status: 400 });
    }

    const existingSecrets = await decryptConnectionSecrets(
      actor.tenantId,
      connectionId,
      connection.encryptedSecrets,
    );
    const updatedSecrets = { ...existingSecrets, ...replacements };
    const publicConfig = isRecord(connection.config) ? connection.config : {};
    const parsedConfig = connector.configSchema.safeParse({
      ...publicConfig,
      ...updatedSecrets,
    });
    if (!parsedConfig.success) {
      return Response.json({ error: "Replacement secrets do not match the connector configuration." }, { status: 400 });
    }

    const separated = splitConnectorSecrets(connector, parsedConfig.data);
    const encryptedSecrets = await encryptConnectionSecrets(
      actor.tenantId,
      connectionId,
      separated.secrets,
    );
    await withTenant(actor.tenantId, async (tx) => {
      await tx.update(connections).set({ encryptedSecrets }).where(and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, actor.tenantId),
      ));
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "connection.secret.rotated",
        entityType: "connection",
        entityId: connectionId,
        payload: { fields: Object.keys(replacements) },
      });
    });

    return Response.json({ rotated: true, fields: Object.keys(replacements) });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to rotate connector credentials.", error);
    return Response.json({ error: "Unable to rotate connector credentials." }, { status: 500 });
  }
}
