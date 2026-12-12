import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { desc, eq, inArray } from "drizzle-orm";
import {
  Archive, Boxes, Cable, CircleGauge, ScrollText,
  Settings, TableProperties, Workflow,
} from "lucide-react";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { connectorConfigJsonSchema } from "@/connectors/types";
import { withTenant } from "@/db";
import { auditEvents, connections } from "@/db/schema";
import { apiKeys, emailInboxes } from "@/db/schema";
import { IntegrationSetup } from "../integrations/integration-setup";
import { ApiKeyManager } from "../settings/api-keys";
import { InboundEmailManager } from "../settings/inbound-email";
import { env } from "@/env";

export const instant = false;

const sections = {
  documents: {
    title: "Documents",
    description: "Uploaded files and their processing history will appear here.",
    icon: Archive,
    action: "Upload a document to get started",
  },
  review: {
    title: "Review queue",
    description: "Documents that need human attention will be routed to this queue.",
    icon: TableProperties,
    action: "No documents need review",
  },
  templates: {
    title: "Templates",
    description: "Choose an extraction schema or create a reusable template.",
    icon: Boxes,
    action: "Template gallery is being prepared",
  },
  workflows: {
    title: "Workflows",
    description: "Configure how documents are validated, reviewed and delivered.",
    icon: Workflow,
    action: "No workflows configured",
  },
  integrations: {
    title: "Integrations",
    description: "Connect destinations for approved structured data.",
    icon: Cable,
    action: "No destinations connected",
  },
  analytics: {
    title: "Analytics",
    description: "Track document volume, processing quality and delivery outcomes.",
    icon: CircleGauge,
    action: "Analytics will appear after processing starts",
  },
  audit: {
    title: "Audit",
    description: "Review a chronological record of workspace activity.",
    icon: ScrollText,
    action: "No audit events yet",
  },
  settings: {
    title: "Settings",
    description: "Manage workspace members, preferences and retention controls.",
    icon: Settings,
    action: "Workspace settings are being prepared",
  },
} as const;

export function generateStaticParams() {
  return Object.keys(sections).map((section) => ({ section }));
}

export default async function WorkspaceSection({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const page = Object.entries(sections).find(([key]) => key === section)?.[1];
  if (!page) notFound();
  const Icon = page.icon;

  if (section === "integrations") {
    let actor;
    try {
      actor = await requireRole("owner", "admin", "reviewer", "viewer");
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.status === 401) redirect("/sign-in");
        notFound();
      }
      throw error;
    }

    const existingConnections = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: connections.id,
        name: connections.name,
        connectorId: connections.connectorId,
        status: connections.status,
      }).from(connections)
        .where(eq(connections.tenantId, actor.tenantId))
        .orderBy(connections.name),
    );
    const connectorCatalog = actor.role === "owner" || actor.role === "admin"
      ? await Promise.all(connectorRegistry.list().map(async (id) => {
        const connector = await connectorRegistry.get(id);
        return {
          id: connector.id,
          name: connector.name,
          category: connector.category,
          authType: connector.authType,
          configSchema: connectorConfigJsonSchema(connector),
        };
      }))
      : [];

    return (
      <main className="app-content">
        <div className="app-heading">
          <div><p>PRIMARY WORKSPACE</p><h1>{page.title}</h1></div>
        </div>
        {(actor.role === "owner" || actor.role === "admin") && (
          <IntegrationSetup connectors={connectorCatalog} />
        )}
        {existingConnections.length ? (
          <section className="connection-list">
            {existingConnections.map((connection) => (
              <article key={connection.id}>
                <div>
                  <strong>{connection.name}</strong>
                  <span>{connection.connectorId} · {connection.status}</span>
                </div>
                <Link href={`/app/integrations/${connection.id}/mapping`}>Edit mapping</Link>
              </article>
            ))}
          </section>
        ) : (
          <section className="app-empty">
            <span className="empty-icon"><Icon size={26} /></span>
            <h2>{page.action}</h2>
            <p>{page.description}</p>
          </section>
        )}
      </main>
    );
  }

  if (section === "audit") {
    let actor;
    try {
      actor = await requireRole("owner", "admin", "reviewer", "uploader", "viewer");
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.status === 401) redirect("/sign-in");
        notFound();
      }
      throw error;
    }
    const healthEvents = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: auditEvents.id,
        action: auditEvents.action,
        payload: auditEvents.payload,
        createdAt: auditEvents.createdAt,
      }).from(auditEvents).where(inArray(auditEvents.action, [
        "connection.health_checked",
        "connection.health_paused",
      ])).orderBy(desc(auditEvents.createdAt)).limit(50),
    );
    return (
      <main className="app-content">
        <div className="app-heading">
          <div><p>PRIMARY WORKSPACE</p><h1>{page.title}</h1></div>
        </div>
        {healthEvents.length ? (
          <section className="connection-list">
            {healthEvents.map((event) => {
              const payload = typeof event.payload === "object" && event.payload !== null
                ? event.payload as { ok?: boolean; connectionName?: string; errorCode?: string; failures?: number }
                : {};
              return (
                <article key={event.id}>
                  <div>
                    <strong>{payload.ok ? "Connection health check passed" : "Connection health check failed"}</strong>
                    <span>
                      {payload.connectionName ?? "Destination"}
                      {payload.errorCode ? ` · ${payload.errorCode}` : ""}
                      {event.action === "connection.health_paused" ? " · Paused after repeated failures" : ""}
                    </span>
                  </div>
                  <time dateTime={event.createdAt.toISOString()}>{event.createdAt.toLocaleString()}</time>
                </article>
              );
            })}
          </section>
        ) : (
          <section className="app-empty">
            <span className="empty-icon"><ScrollText size={26} /></span>
            <h2>{page.action}</h2>
            <p>{page.description}</p>
          </section>
        )}
      </main>
    );
  }

  if (section === "settings") {
    let actor;
    try {
      actor = await requireRole("owner", "admin");
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.status === 401) redirect("/sign-in");
        notFound();
      }
      throw error;
    }
    const apiKeyRecords = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
        expiresAt: apiKeys.expiresAt,
        lastUsedAt: apiKeys.lastUsedAt,
        lastUsedIp: apiKeys.lastUsedIp,
        revokedAt: apiKeys.revokedAt,
      }).from(apiKeys).where(eq(apiKeys.tenantId, actor.tenantId)).orderBy(desc(apiKeys.createdAt)),
    );
    const [emailInbox] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: emailInboxes.id,
        address: emailInboxes.address,
        allowedSenders: emailInboxes.allowedSenders,
        provider: emailInboxes.provider,
        enabled: emailInboxes.enabled,
        replyWithStatus: emailInboxes.replyWithStatus,
      }).from(emailInboxes).where(eq(emailInboxes.tenantId, actor.tenantId)).limit(1),
    );
    return (
      <main className="app-content">
        <div className="app-heading">
          <div><p>PRIMARY WORKSPACE</p><h1>{page.title}</h1></div>
        </div>
        <ApiKeyManager
          key={actor.tenantId}
          initialKeys={apiKeyRecords.map((record) => ({
            ...record,
            createdAt: record.createdAt.toISOString(),
            expiresAt: record.expiresAt?.toISOString() ?? null,
            lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
            revokedAt: record.revokedAt?.toISOString() ?? null,
          }))}
        />
        <InboundEmailManager
          initialInbox={emailInbox
            ? { ...emailInbox, imapConfigured: emailInbox.provider === "imap" }
            : null}
          configured={Boolean(env.INBOUND_EMAIL_DOMAIN && env.INBOUND_EMAIL_WEBHOOK_SECRET)}
        />
      </main>
    );
  }

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>PRIMARY WORKSPACE</p><h1>{page.title}</h1></div>
      </div>
      <section className="app-empty">
        <span className="empty-icon"><Icon size={26} /></span>
        <h2>{page.action}</h2>
        <p>{page.description}</p>
      </section>
    </main>
  );
}
