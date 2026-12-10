import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { eq } from "drizzle-orm";
import {
  Archive, Boxes, Cable, CircleGauge, ScrollText,
  Settings, TableProperties, Workflow,
} from "lucide-react";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { connections } from "@/db/schema";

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

    return (
      <main className="app-content">
        <div className="app-heading">
          <div><p>PRIMARY WORKSPACE</p><h1>{page.title}</h1></div>
        </div>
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
            <p>{page.description} Connection setup is not available yet.</p>
          </section>
        )}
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
