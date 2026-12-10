import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { mappingRulesSchema, schemaFieldPaths } from "@/connectors/mapping-rules";
import { executeMappingRules, getMappingLookupTableIds } from "@/connectors/mapping-transform";
import { connectorRegistry } from "@/connectors";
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

const previewRoles = ["owner", "admin", "reviewer", "viewer"] as const;
const bodySchema = z.object({
  templateId: z.uuid(),
  templateVersion: z.number().int().positive(),
  rules: mappingRulesSchema,
}).strict();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const actor = await requireRole(...previewRoles);
    const { connectionId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }
    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid template and mapping rules are required." }, { status: 400 });
    }

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [connection] = await tx.select({
        id: connections.id,
        connectorId: connections.connectorId,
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

      const runs = await tx.select({ id: extractionRuns.id })
        .from(extractionRuns)
        .where(and(
          eq(extractionRuns.tenantId, actor.tenantId),
          eq(extractionRuns.templateId, template.id),
          eq(extractionRuns.templateVersion, parsed.data.templateVersion),
          eq(extractionRuns.status, "approved"),
        ))
        .orderBy(desc(extractionRuns.createdAt))
        .limit(5);

      const lookupIds = getMappingLookupTableIds(parsed.data.rules);
      const availableLookupTables = lookupIds.length
        ? await tx.select({ id: lookupTables.id })
          .from(lookupTables)
          .where(and(
            eq(lookupTables.tenantId, actor.tenantId),
            inArray(lookupTables.id, lookupIds),
          ))
        : [];
      if (availableLookupTables.length !== lookupIds.length) {
        return { state: "invalid_lookup" as const };
      }

      const lookupRows = lookupIds.length
        ? await tx.select({
          tableId: lookupEntries.lookupTableId,
          key: lookupEntries.key,
          value: lookupEntries.value,
        }).from(lookupEntries).where(and(
          eq(lookupEntries.tenantId, actor.tenantId),
          inArray(lookupEntries.lookupTableId, lookupIds),
        ))
        : [];
      const entriesByTable = new Map<string, Array<{ key: string; value: unknown }>>();
      for (const row of lookupRows) {
        const entries = entriesByTable.get(row.tableId) ?? [];
        entries.push({ key: row.key, value: row.value });
        entriesByTable.set(row.tableId, entries);
      }
      const lookups = Object.fromEntries(availableLookupTables.map((table) => [
        table.id,
        Object.fromEntries((entriesByTable.get(table.id) ?? []).map((entry) => [
          entry.key,
          entry.value,
        ])),
      ]));

      const previews = [];
      for (const run of runs) {
        const fields = await tx.select({
          path: extractedFields.path,
          value: extractedFields.value,
        }).from(extractedFields).where(and(
          eq(extractedFields.tenantId, actor.tenantId),
          eq(extractedFields.runId, run.id),
        ));
        const sourceFields = Object.fromEntries(fields.map((field) => [field.path, field.value]));
        const mapped = executeMappingRules(sourceFields, parsed.data.rules, lookups);
        previews.push({ runId: run.id, fields: mapped });
      }
      return {
        state: "ready" as const,
        connection,
        sourceFields: schemaFieldPaths(template.jsonSchema),
        previews,
      };
    });

    if (result.state === "not_found") {
      return Response.json({ error: "Connection or template not found." }, { status: 404 });
    }
    if (result.state === "invalid_lookup") {
      return Response.json({ error: "A referenced lookup table is not available." }, { status: 404 });
    }

    const connector = await connectorRegistry.get(result.connection.connectorId);
    const destinationSchema = connector.mappingTargetSchema
      ? z.toJSONSchema(connector.mappingTargetSchema)
      : {};
    const destinationPaths = schemaFieldPaths(destinationSchema);
    const mappedDestinations = new Set(parsed.data.rules.map((rule) => rule.destinationPath));
    const unmappedRequired = isRecord(destinationSchema) && Array.isArray(destinationSchema.required)
      ? destinationSchema.required.filter((path): path is string =>
        typeof path === "string" && !mappedDestinations.has(path),
      )
      : [];

    return Response.json({
      previews: result.previews,
      sourceFields: result.sourceFields,
      destinationFields: destinationPaths,
      unmappedRequired,
      typeMismatches: result.previews.flatMap((preview) =>
        connector.mappingTargetSchema
          ? connector.mappingTargetSchema.safeParse(preview.fields).success
            ? []
            : [{ runId: preview.runId, message: "The mapped payload does not match the destination schema." }]
          : [],
      ),
      ruleCount: parsed.data.rules.length,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to preview mapping.", error);
    return Response.json({ error: "Unable to preview mapping." }, { status: 500 });
  }
}
