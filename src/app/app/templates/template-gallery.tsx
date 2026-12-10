"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { templateFunctionGroups } from "@/templates/template-format";

type FunctionGroup = (typeof templateFunctionGroups)[number];

interface SystemTemplate {
  key: string;
  version: number;
  title: string;
  description: string;
  functionGroup: FunctionGroup;
  languages: string[];
  schema: Record<string, unknown>;
  sample: unknown;
  accuracyBadge: {
    status: "verified" | "beta";
    fieldF1: number | null;
    source: "snapshot" | "live";
  };
}

interface WorkspaceTemplate {
  id: string;
  key: string;
  version: number;
  schema: unknown;
  status: string;
}

interface TemplateGalleryProps {
  systemTemplates: SystemTemplate[];
  workspaceTemplates: WorkspaceTemplate[];
  canManage: boolean;
}

const groups: Array<"all" | FunctionGroup> = [
  "all",
  "finance",
  "logistics",
  "hr",
  "legal",
  "insurance",
  "healthcare",
  "real-estate",
  "education",
  "public-sector",
  "general",
];

export function TemplateGallery({
  systemTemplates,
  workspaceTemplates,
  canManage,
}: TemplateGalleryProps) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<(typeof groups)[number]>("all");
  const [pending, setPending] = useState<string>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return systemTemplates.filter((template) =>
      (group === "all" || template.functionGroup === group)
      && (!normalized || [
        template.title,
        template.description,
        template.key,
        template.functionGroup,
      ].some((value) => value.toLocaleLowerCase().includes(normalized))),
    );
  }, [group, query, systemTemplates]);

  async function copyTemplate(template: SystemTemplate, mode: "use" | "customize") {
    const actionId = `${template.key}:${mode}`;
    setPending(actionId);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/templates/duplicate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: template.key, version: template.version, mode }),
      });
      const result = await response.json() as { key?: string; version?: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to copy the template.");
      setMessage(mode === "use"
        ? `${template.title} v${result.version} is now available in this workspace.`
        : `${template.title} was copied as a private draft (v${result.version}).`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to copy the template.");
    } finally {
      setPending(undefined);
    }
  }

  return (
    <div className="template-gallery">
      <section className="template-gallery-controls" aria-label="Filter templates">
        <label>
          <span>Search templates</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search title, description or key"
          />
        </label>
        <label>
          <span>Function group</span>
          <select
            value={group}
            onChange={(event) => {
              const selected = groups.find((item) => item === event.target.value);
              if (selected) setGroup(selected);
            }}
          >
            {groups.map((item) => (
              <option key={item} value={item}>{item === "all" ? "All groups" : item}</option>
            ))}
          </select>
        </label>
      </section>

      {message && <p className="lookup-message" role="status">{message}</p>}
      {error && <p className="mapping-error" role="alert">{error}</p>}

      {workspaceTemplates.length > 0 && (
        <section>
          <h2>Workspace templates</h2>
          <div className="template-card-grid">
            {workspaceTemplates.map((template) => (
              <article className="template-card" key={template.id}>
                <div className="template-card-heading">
                  <h3>{template.key}</h3>
                  <span>{template.status}</span>
                </div>
                <p>Private version {template.version}</p>
                <details>
                  <summary>Preview schema</summary>
                  <pre>{JSON.stringify(template.schema, null, 2)}</pre>
                </details>
              </article>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2>System templates <span>{filtered.length}</span></h2>
        {filtered.length ? (
          <div className="template-card-grid">
            {filtered.map((template) => (
              <article className="template-card" key={`${template.key}:${template.version}`}>
                <div className="template-card-heading">
                  <h3>{template.title}</h3>
                  <span className={`template-badge ${template.accuracyBadge.status}`}>
                    {template.accuracyBadge.status === "beta"
                      ? "Beta"
                      : `${((template.accuracyBadge.fieldF1 ?? 0) * 100).toFixed(0)}% ${template.accuracyBadge.source} F1`}
                  </span>
                </div>
                <p>{template.description}</p>
                <div className="template-card-meta">
                  <span>{template.functionGroup}</span>
                  <span>v{template.version}</span>
                  <span>{template.languages.join(", ")}</span>
                </div>
                <details>
                  <summary>Preview schema and sample</summary>
                  <h4>Schema</h4>
                  <pre>{JSON.stringify(template.schema, null, 2)}</pre>
                  <h4>Synthetic sample output</h4>
                  <pre>{JSON.stringify(template.sample, null, 2)}</pre>
                </details>
                {canManage && (
                  <div className="template-card-actions">
                    <button
                      type="button"
                      className="app-primary"
                      disabled={pending !== undefined}
                      onClick={() => void copyTemplate(template, "use")}
                    >
                      {pending === `${template.key}:use` ? "Adding…" : "Use this template"}
                    </button>
                    <button
                      type="button"
                      className="filter-reset"
                      disabled={pending !== undefined}
                      onClick={() => void copyTemplate(template, "customize")}
                    >
                      {pending === `${template.key}:customize` ? "Copying…" : "Duplicate to customise"}
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : <p className="mapping-hint">No templates match these filters.</p>}
      </section>
    </div>
  );
}
