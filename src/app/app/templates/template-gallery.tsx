"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { customTemplateInterchangeSchema } from "@/templates/custom-template";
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
  liveF1: number | null;
}

interface WorkspaceTemplate {
  id: string;
  key: string;
  version: number;
  schema: unknown;
  status: string;
  upgradeAvailable: number | null;
  versionDiff: {
    previousVersion: number;
    breaking: boolean;
    changes: Array<{ details: string; breaking: boolean }>;
  } | null;
}

interface UpgradeReview {
  templateId: string;
  previewId?: string;
  allowed: boolean;
  before: { f1: number };
  after: { f1: number };
  breaking: boolean;
  changes: Array<{ details: string; breaking: boolean }>;
  affectedMappings: Array<{ connection: string; affectedPaths: string[] }>;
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
  const [upgradeReview, setUpgradeReview] = useState<UpgradeReview>();
  const [importing, setImporting] = useState(false);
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

  async function exportTemplate(template: WorkspaceTemplate) {
    setError("");
    setMessage("");
    try {
      const response = await fetch(`/api/templates/${encodeURIComponent(template.id)}/export`);
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to export template.");
      const download = document.createElement("a");
      download.href = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], {
        type: "application/json",
      }));
      download.download = `${template.key}-v${template.version}.json`;
      download.click();
      URL.revokeObjectURL(download.href);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to export template.");
    }
  }

  async function upgradeTemplate(
    template: WorkspaceTemplate,
    action: "preview" | "apply",
    previewId?: string,
  ) {
    setPending(template.id);
    setError("");
    if (action === "preview") {
      setMessage("");
      setUpgradeReview(undefined);
    }
    try {
      const response = await fetch(`/api/templates/${encodeURIComponent(template.id)}/upgrade`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...(previewId ? { previewId } : {}) }),
      });
      const result = await response.json() as {
        previewId?: string;
        allowed?: boolean;
        expiresInSeconds?: number;
        template?: { version: number };
        before?: { f1: number };
        after?: { f1: number };
        breaking?: boolean;
        changes?: Array<{ details: string; breaking: boolean }>;
        affectedMappings?: Array<{ connection: string; affectedPaths: string[] }>;
        error?: string;
      };
      if (!response.ok) {
        const metrics = result.before && result.after
          ? ` Previous F1: ${(result.before.f1 * 100).toFixed(1)}%; new F1: ${(result.after.f1 * 100).toFixed(1)}%.`
          : "";
        throw new Error(`${result.error ?? "Unable to evaluate template upgrade."}${metrics}`);
      }
      if (action === "preview") {
        if (
          !result.before
          || !result.after
          || typeof result.allowed !== "boolean"
          || typeof result.breaking !== "boolean"
          || !result.changes
          || !result.affectedMappings
        ) {
          throw new Error("The template upgrade preview response is incomplete.");
        }
        setUpgradeReview({
          templateId: template.id,
          previewId: result.previewId,
          allowed: result.allowed,
          before: result.before,
          after: result.after,
          breaking: result.breaking,
          changes: result.changes,
          affectedMappings: result.affectedMappings,
        });
        return;
      }
      const affected = result.affectedMappings?.map((mapping) =>
        `${mapping.connection}: ${mapping.affectedPaths.join(", ")}`,
      ) ?? [];
      setMessage(
        `Upgraded to workspace v${result.template?.version}. Live synthetic F1: `
        + `${((result.before?.f1 ?? 0) * 100).toFixed(1)}% → ${((result.after?.f1 ?? 0) * 100).toFixed(1)}%.`
        + (affected.length
          ? ` Affected mappings remain pinned to the prior version: ${affected.join("; ")}.`
          : ""),
      );
      setUpgradeReview(undefined);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to evaluate template upgrade.");
    } finally {
      setPending(undefined);
    }
  }

  async function importTemplate(file: File) {
    setError("");
    setMessage("");
    if (file.size > 1_000_000) {
      setError("Template files must be smaller than 1 MB.");
      return;
    }
    setImporting(true);
    try {
      const imported = customTemplateInterchangeSchema.safeParse(
        JSON.parse(await file.text()) as unknown,
      );
      if (!imported.success) throw new Error("File is not a supported custom template export.");
      const response = await fetch("/api/templates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(imported.data.template),
      });
      const result = await response.json() as { key?: string; version?: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to import template.");
      setMessage(`${result.key} v${result.version} imported as a private draft.`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to import template.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="template-gallery">
      {canManage && (
        <section className="template-gallery-controls" aria-label="Import template">
          <label>
            <span>Import custom template JSON</span>
            <input
              type="file"
              accept="application/json,.json"
              disabled={importing}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importTemplate(file);
              }}
            />
          </label>
          {importing && <span role="status">Importing template…</span>}
        </section>
      )}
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
                {template.upgradeAvailable !== null && (
                  <div className="template-upgrade">
                    <p>Upgrade available: system template v{template.upgradeAvailable}</p>
                    <button
                      type="button"
                      className="filter-reset"
                      disabled={pending === template.id}
                      onClick={() => void upgradeTemplate(template, "preview")}
                    >
                      {pending === template.id ? "Evaluating…" : "Review upgrade"}
                    </button>
                    {upgradeReview?.templateId === template.id && (
                      <section className="template-upgrade-review" aria-label={`Upgrade review for ${template.key}`}>
                        <h4>Review template upgrade</h4>
                        <p>
                          Synthetic F1: {(upgradeReview.before.f1 * 100).toFixed(1)}% →{" "}
                          {(upgradeReview.after.f1 * 100).toFixed(1)}%.
                        </p>
                        <p>
                          {upgradeReview.breaking
                            ? "Breaking changes detected."
                            : "No breaking changes detected."}
                        </p>
                        {!upgradeReview.allowed && (
                          <p role="alert">Upgrade blocked because F1 drops by more than two points.</p>
                        )}
                        {upgradeReview.changes.length > 0 && (
                          <ul>
                            {upgradeReview.changes.map((change, index) => (
                              <li key={`${index}:${change.details}`}>
                                {change.details}{change.breaking ? " (breaking)" : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                        {upgradeReview.affectedMappings.length > 0 && (
                          <>
                            <p>These mappings stay pinned to the old version:</p>
                            <ul>
                              {upgradeReview.affectedMappings.map((mapping) => (
                                <li key={`${mapping.connection}:${mapping.affectedPaths.join(",")}`}>
                                  {mapping.connection}: {mapping.affectedPaths.join(", ")}
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                        <button
                          type="button"
                          className="filter-reset"
                          disabled={!upgradeReview.allowed || !upgradeReview.previewId || pending === template.id}
                          onClick={() => void upgradeTemplate(
                            template,
                            "apply",
                            upgradeReview.previewId,
                          )}
                        >
                          {pending === template.id ? "Applying…" : "Confirm upgrade"}
                        </button>
                        <button
                          type="button"
                          className="filter-reset"
                          disabled={pending === template.id}
                          onClick={() => setUpgradeReview(undefined)}
                        >
                          Cancel
                        </button>
                      </section>
                    )}
                  </div>
                )}
                <details>
                  <summary>Preview schema</summary>
                  <pre>{JSON.stringify(template.schema, null, 2)}</pre>
                </details>
                {template.versionDiff && (
                  <details>
                    <summary>Diff from v{template.versionDiff.previousVersion}</summary>
                    <p className="mapping-hint">
                      {template.versionDiff.breaking ? "Breaking changes detected." : "No breaking changes detected."}
                    </p>
                    {template.versionDiff.changes.length
                      ? <ul>{template.versionDiff.changes.map((change, index) => (
                        <li key={`${index}:${change.details}`}>
                          {change.details}{change.breaking ? " (breaking)" : ""}
                        </li>
                      ))}</ul>
                      : <p className="mapping-hint">No schema or validation-rule changes.</p>}
                  </details>
                )}
                {canManage && (
                  <button
                    type="button"
                    className="filter-reset"
                    onClick={() => void exportTemplate(template)}
                  >
                    Export JSON
                  </button>
                )}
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
                  <span className={`template-badge${template.liveF1 === null || template.liveF1 < 0.9 ? " beta" : " verified"}`}>
                    {template.liveF1 !== null && template.liveF1 >= 0.9
                      ? `Verified · ${(template.liveF1 * 100).toFixed(0)}% live F1`
                      : template.liveF1 === null
                        ? "Beta · live accuracy not measured"
                        : `Beta · ${(template.liveF1 * 100).toFixed(0)}% live F1`}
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
