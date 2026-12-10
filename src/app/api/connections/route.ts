import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { ConnectorConfigError, splitConnectorSecrets } from "@/connectors/config";
import { connectorConfigJsonSchema } from "@/connectors/types";
import { encryptConnectionSecrets } from "@/connectors/tenant-key-store";
import { withTenant } from "@/db";
import { auditEvents, connections } from "@/db/schema";

const requestSchema = z.object({
  connectorId: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().trim().min(1).max(160),
  config: z.record(z.string(), z.unknown()),
}).strict();

export async function GET() {
  try {
    await requireRole("owner", "admin");
    const catalog = await Promise.all(connectorRegistry.list().map(async (id) => {
      const connector = await connectorRegistry.get(id);
      return {
        id: connector.id,
        name: connector.name,
        category: connector.category,
        authType: connector.authType,
        configSchema: connectorConfigJsonSchema(connector),
      };
    }));
    return Response.json({ connectors: catalog });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to load connector catalog.", error);
    return Response.json({ error: "Unable to load connector catalog." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsedBody = requestSchema.safeParse(body);
    if (!parsedBody.success) {
      return Response.json({ error: "Provide a valid connector, name, and configuration object." }, { status: 400 });
    }

    const connector = await connectorRegistry.get(parsedBody.data.connectorId);
    const parsedConfig = connector.configSchema.safeParse(parsedBody.data.config);
    if (!parsedConfig.success) {
      return Response.json({ error: "Connector configuration does not match the connector schema." }, { status: 400 });
    }

    const config = parsedConfig.data;
    let separated: ReturnType<typeof splitConnectorSecrets>;
    try {
      separated = splitConnectorSecrets(connector, config);
    } catch (error) {
      if (error instanceof ConnectorConfigError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }

    const id = randomUUID();
    const encryptedSecrets = await encryptConnectionSecrets(actor.tenantId, id, separated.secrets);
    const connection = await withTenant(actor.tenantId, async (tx) => {
      const [created] = await tx.insert(connections).values({
        id,
        tenantId: actor.tenantId,
        connectorId: connector.id,
        name: parsedBody.data.name,
        config: separated.publicConfig,
        encryptedSecrets,
      }).returning({
        id: connections.id,
        name: connections.name,
        connectorId: connections.connectorId,
        status: connections.status,
      });
      if (!created) throw new Error("Unable to create connector connection.");
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "connection.created",
        entityType: "connection",
        entityId: created.id,
        payload: { name: created.name, connectorId: created.connectorId },
      });
      return created;
    });

    return Response.json(connection, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to create connector connection.", error);
    return Response.json({ error: "Unable to create connector connection." }, { status: 500 });
  }
}
