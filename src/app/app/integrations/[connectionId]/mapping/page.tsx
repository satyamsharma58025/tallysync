import { and, desc, eq, isNull, or } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { mappingRulesSchema, schemaFieldPaths } from "@/connectors/mapping-rules";
import { withTenant } from "@/db";
import { connections, lookupTables, mappings, templates } from "@/db/schema";
import { MappingEditor } from "./mapping-editor";

const mappingViewRoles = ["owner", "admin", "reviewer", "viewer"] as const;

export const instant = false;

export default async function MappingPage({
  params,
  searchParams,
}: {
  params: Promise<{ connectionId: string }>;
  searchParams: Promise<{ templateId?: string | string[] }>;
}) {
  let actor;
  try {
    actor = await requireRole(...mappingViewRoles);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app/integrations");
    }
    throw error;
  }

  const { connectionId } = await params;
  if (!z.uuid().safeParse(connectionId).success) notFound();

  const [connection] = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: connections.id,
      name: connections.name,
      connectorId: connections.connectorId,
    }).from(connections)
      .where(and(
        eq(connections.id, connectionId),
        eq(connections.tenantId, actor.tenantId),
      ))
      .limit(1),
  );
  if (!connection) notFound();

  const availableTemplates = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: templates.id,
      key: templates.key,
      version: templates.version,
      jsonSchema: templates.jsonSchema,
    }).from(templates)
      .where(and(
        eq(templates.status, "active"),
        or(isNull(templates.tenantId), eq(templates.tenantId, actor.tenantId)),
      ))
      .orderBy(templates.key, desc(templates.version)),
  );
  const requestedTemplateId = (await searchParams).templateId;
  const templateId = Array.isArray(requestedTemplateId) ? requestedTemplateId[0] : requestedTemplateId;
  const selectedTemplate = availableTemplates.find((template) => template.id === templateId)
    ?? availableTemplates[0];
  if (!selectedTemplate) {
    return (
      <main className="app-content">
        <div className="app-heading">
          <div><p>INTEGRATION MAPPING</p><h1>{connection.name}</h1></div>
        </div>
        <section className="app-empty">
          <h2>No active templates available</h2>
          <p>Activate a template before creating a destination mapping.</p>
        </section>
      </main>
    );
  }

  const versions = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: mappings.id,
      version: mappings.version,
      status: mappings.status,
      rules: mappings.rules,
      createdAt: mappings.createdAt,
    }).from(mappings)
      .where(and(
        eq(mappings.tenantId, actor.tenantId),
        eq(mappings.connectionId, connection.id),
        eq(mappings.templateId, selectedTemplate.id),
        eq(mappings.templateVersion, selectedTemplate.version),
      ))
      .orderBy(desc(mappings.version)),
  );
  const versionHistory = versions.map((version) => {
    const parsedRules = mappingRulesSchema.safeParse(version.rules);
    if (!parsedRules.success) throw new Error(`Stored mapping version ${version.version} is invalid.`);
    return { ...version, rules: parsedRules.data };
  });
  const availableLookupTables = await withTenant(actor.tenantId, (tx) =>
    tx.select({ id: lookupTables.id, name: lookupTables.name })
      .from(lookupTables)
      .where(eq(lookupTables.tenantId, actor.tenantId))
      .orderBy(lookupTables.name),
  );
  const latest = versionHistory[0];

  const connector = await connectorRegistry.get(connection.connectorId);
  const destinationSchema = connector.mappingTargetSchema
    ? z.toJSONSchema(connector.mappingTargetSchema)
    : {};

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>INTEGRATION MAPPING</p><h1>{connection.name}</h1></div>
      </div>
      <MappingEditor
        connectionId={connection.id}
        connectionName={connection.name}
        connectorName={connector.name}
        templates={availableTemplates.map((template) => ({
          id: template.id,
          key: template.key,
          version: template.version,
        }))}
        templateId={selectedTemplate.id}
        templateKey={selectedTemplate.key}
        templateVersion={selectedTemplate.version}
        sourceFields={schemaFieldPaths(selectedTemplate.jsonSchema)}
        destinationFields={schemaFieldPaths(destinationSchema)}
        lookupTables={availableLookupTables}
        initialRules={latest?.rules ?? []}
        canManage={actor.role === "owner" || actor.role === "admin"}
        versions={versionHistory.map((version) => ({
          id: version.id,
          version: version.version,
          status: version.status,
          createdAt: version.createdAt.toISOString(),
          rules: version.rules,
        }))}
      />
    </main>
  );
}
