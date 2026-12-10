import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { getMappingLookupTableIds, executeMappingRules } from "@/connectors/mapping-transform";
import { decryptConnectionSecrets } from "@/connectors/tenant-key-store";
import { redactSecrets, redactSensitiveValues } from "@/connectors/secrets";
import { mappingRulesSchema } from "@/connectors/mapping-rules";
import { withTenant } from "@/db";
import {
  connections,
  extractedFields,
  extractionRuns,
  lookupEntries,
  lookupTables,
  templates,
} from "@/db/schema";
import { documentIdSchema } from "@/storage/upload-validation";

const dryRunRoles = ["owner", "admin", "reviewer", "viewer"] as const;
const bodySchema = z.object({
  runId: z.uuid(),
  templateId: z.uuid(),
  templateVersion: z.number().int().positive(),
  rules: mappingRulesSchema,
}).strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const actor = await requireRole(...dryRunRoles);
    const { connectionId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }
    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid approved run and mapping rules are required." }, { status: 400 });
    }

    const prepared = await withTenant(actor.tenantId, async (tx) => {
      const [connection] = await tx.select({
        id: connections.id,
        connectorId: connections.connectorId,
        config: connections.config,
        encryptedSecrets: connections.encryptedSecrets,
      }).from(connections).where(and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, actor.tenantId),
      )).limit(1);
      if (!connection) return { state: "not_found" as const };

      const [template] = await tx.select({
        id: templates.id,
        jsonSchema: templates.jsonSchema,
      }).from(templates).where(and(
        eq(templates.id, parsed.data.templateId),
        eq(templates.version, parsed.data.templateVersion),
        eq(templates.status, "active"),
        or(isNull(templates.tenantId), eq(templates.tenantId, actor.tenantId)),
      )).limit(1);
      if (!template) return { state: "not_found" as const };

      const [run] = await tx.select({ id: extractionRuns.id })
        .from(extractionRuns).where(and(
          eq(extractionRuns.id, parsed.data.runId),
          eq(extractionRuns.tenantId, actor.tenantId),
          eq(extractionRuns.templateId, template.id),
          eq(extractionRuns.templateVersion, parsed.data.templateVersion),
          eq(extractionRuns.status, "approved"),
        )).limit(1);
      if (!run) return { state: "run_not_found" as const };

      const tableIds = getMappingLookupTableIds(parsed.data.rules);
      const tables = tableIds.length
        ? await tx.select({ id: lookupTables.id }).from(lookupTables).where(and(
          eq(lookupTables.tenantId, actor.tenantId),
          inArray(lookupTables.id, tableIds),
        ))
        : [];
      if (tables.length !== tableIds.length) return { state: "lookup_not_found" as const };

      const entries = tableIds.length
        ? await tx.select({
          tableId: lookupEntries.lookupTableId,
          key: lookupEntries.key,
          value: lookupEntries.value,
        }).from(lookupEntries).where(and(
          eq(lookupEntries.tenantId, actor.tenantId),
          inArray(lookupEntries.lookupTableId, tableIds),
        ))
        : [];
      const entriesByTable = new Map<string, Array<{ key: string; value: unknown }>>();
      for (const entry of entries) {
        const values = entriesByTable.get(entry.tableId) ?? [];
        values.push({ key: entry.key, value: entry.value });
        entriesByTable.set(entry.tableId, values);
      }
      const lookups = Object.fromEntries(tables.map((table) => [
        table.id,
        Object.fromEntries((entriesByTable.get(table.id) ?? []).map((entry) => [
          entry.key,
          entry.value,
        ])),
      ]));
      const fields = await tx.select({
        path: extractedFields.path,
        value: extractedFields.value,
      }).from(extractedFields).where(and(
        eq(extractedFields.tenantId, actor.tenantId),
        eq(extractedFields.runId, run.id),
      ));

      return {
        state: "ready" as const,
        connection,
        payload: {
          runId: run.id,
          mappingVersion: 0,
          mappingRules: parsed.data.rules,
          fields: executeMappingRules(
            Object.fromEntries(fields.map((field) => [field.path, field.value])),
            parsed.data.rules,
            lookups,
          ),
        },
      };
    });

    if (prepared.state === "not_found") {
      return Response.json({ error: "Connection or template not found." }, { status: 404 });
    }
    if (prepared.state === "run_not_found") {
      return Response.json({ error: "Approved run not found for this template." }, { status: 404 });
    }
    if (prepared.state === "lookup_not_found") {
      return Response.json({ error: "A referenced lookup table is not available." }, { status: 404 });
    }

    const connector = await connectorRegistry.get(prepared.connection.connectorId);
    const secrets = await decryptConnectionSecrets(
      actor.tenantId,
      prepared.connection.id,
      prepared.connection.encryptedSecrets,
    );
    const configResult = connector.configSchema.safeParse({
      ...(typeof prepared.connection.config === "object" && prepared.connection.config !== null
        ? prepared.connection.config
        : {}),
      ...secrets,
    });
    if (!configResult.success) {
      return Response.json({ error: "Saved connector configuration is invalid." }, { status: 422 });
    }

    const result = await connector.dryRun(prepared.payload, configResult.data);
    return Response.json({
      supported: result.supported,
      request: redactSecrets(redactSensitiveValues(result.request, Object.values(secrets))),
      response: redactSecrets(redactSensitiveValues(result.response, Object.values(secrets))),
      message: result.message,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to dry-run connector mapping.", error);
    return Response.json({ error: "Unable to dry-run connector mapping." }, { status: 500 });
  }
}
