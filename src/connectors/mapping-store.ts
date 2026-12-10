import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { withTenant } from "../db";
import { auditEvents, connections, lookupTables, mappings, templates } from "../db/schema";
import { schemaFieldPaths } from "./mapping-rules";
import type { MappingRule } from "./mapping-rules";

export async function saveMappingVersion(
  tenantId: string,
  input: {
    connectionId: string;
    templateId: string;
    templateVersion: number;
    rules: MappingRule[];
  },
) {
  return withTenant(tenantId, async (tx) => {
    const [connection] = await tx.select({ id: connections.id })
      .from(connections)
      .where(and(
        eq(connections.id, input.connectionId),
        eq(connections.tenantId, tenantId),
      ))
      .for("update")
      .limit(1);
    if (!connection) return { state: "connection_not_found" as const };

    const [template] = await tx.select({
      id: templates.id,
      jsonSchema: templates.jsonSchema,
    })
      .from(templates)
      .where(and(
        eq(templates.id, input.templateId),
        eq(templates.version, input.templateVersion),
        eq(templates.status, "active"),
        or(isNull(templates.tenantId), eq(templates.tenantId, tenantId)),
      ))
      .limit(1);
    if (!template) return { state: "template_not_found" as const };

    const availableSourcePaths = new Set(schemaFieldPaths(template.jsonSchema));
    const referencedPaths = input.rules.flatMap((rule) => {
      const transformPaths = rule.transform.type === "concat"
        ? rule.transform.sourcePaths
        : rule.transform.type === "currencyConvert" && rule.transform.datePath
          ? [rule.transform.datePath]
          : [];
      return [...(rule.sourcePath ? [rule.sourcePath] : []), ...transformPaths];
    });
    if (referencedPaths.some((path) => !availableSourcePaths.has(path))) {
      return { state: "invalid_source_path" as const };
    }
    const lookupTableIds = [...new Set(input.rules.flatMap((rule) =>
      rule.transform.type === "lookup" ? [rule.transform.tableId] : [],
    ))];
    if (lookupTableIds.length) {
      const availableTables = await tx.select({ id: lookupTables.id })
        .from(lookupTables)
        .where(and(
          eq(lookupTables.tenantId, tenantId),
          inArray(lookupTables.id, lookupTableIds),
        ));
      if (availableTables.length !== lookupTableIds.length) {
        return { state: "lookup_table_not_found" as const };
      }
    }

    const [latest] = await tx.select({ version: mappings.version })
      .from(mappings)
      .where(and(
        eq(mappings.tenantId, tenantId),
        eq(mappings.templateId, input.templateId),
        eq(mappings.templateVersion, input.templateVersion),
        eq(mappings.connectionId, input.connectionId),
      ))
      .orderBy(desc(mappings.version))
      .limit(1);

    const [mapping] = await tx.insert(mappings).values({
      tenantId,
      templateId: input.templateId,
      templateVersion: input.templateVersion,
      connectionId: input.connectionId,
      version: (latest?.version ?? 0) + 1,
      rules: input.rules,
      status: "draft",
    }).returning({
      id: mappings.id,
      version: mappings.version,
      status: mappings.status,
      rules: mappings.rules,
      createdAt: mappings.createdAt,
    });
    if (!mapping) throw new Error("Mapping version was not created.");
    return { state: "saved" as const, mapping };
  });
}

export async function activateMappingVersion(
  tenantId: string,
  actorId: string,
  connectionId: string,
  mappingId: string,
) {
  return withTenant(tenantId, async (tx) => {
    const [connection] = await tx.select({ id: connections.id })
      .from(connections)
      .where(and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, tenantId),
      ))
      .for("update")
      .limit(1);
    if (!connection) return { state: "connection_not_found" as const };

    const [mapping] = await tx.select({
      id: mappings.id,
      templateId: mappings.templateId,
      templateVersion: mappings.templateVersion,
      version: mappings.version,
    }).from(mappings)
      .where(and(
        eq(mappings.id, mappingId),
        eq(mappings.tenantId, tenantId),
        eq(mappings.connectionId, connectionId),
      ))
      .for("update")
      .limit(1);
    if (!mapping) return { state: "mapping_not_found" as const };

    const [template] = await tx.select({ id: templates.id })
      .from(templates)
      .where(and(
        eq(templates.id, mapping.templateId),
        eq(templates.version, mapping.templateVersion),
        eq(templates.status, "active"),
        or(isNull(templates.tenantId), eq(templates.tenantId, tenantId)),
      ))
      .limit(1);
    if (!template) return { state: "template_not_found" as const };

    await tx.update(mappings).set({ status: "draft" })
      .where(and(
        eq(mappings.tenantId, tenantId),
        eq(mappings.connectionId, connectionId),
        eq(mappings.templateId, mapping.templateId),
        eq(mappings.templateVersion, mapping.templateVersion),
        eq(mappings.status, "active"),
        ne(mappings.id, mapping.id),
      ));
    await tx.update(mappings).set({ status: "active" })
      .where(and(
        eq(mappings.id, mapping.id),
        eq(mappings.tenantId, tenantId),
      ));
    await tx.insert(auditEvents).values({
      tenantId,
      actor: actorId,
      action: "mapping.activated",
      entityType: "mapping",
      entityId: mapping.id,
      payload: {
        connectionId,
        templateId: mapping.templateId,
        templateVersion: mapping.templateVersion,
        version: mapping.version,
      },
    });
    return { state: "activated" as const, mapping };
  });
}
