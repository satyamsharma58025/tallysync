import { notFound } from "next/navigation";
import {
  Archive, Boxes, Cable, CircleGauge, ScrollText,
  Settings, TableProperties, Workflow,
} from "lucide-react";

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
