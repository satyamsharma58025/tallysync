"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { mappingTransformSchema } from "@/connectors/mapping-rules";
import { diffMappingRules } from "@/connectors/mapping-version-diff";
import type { MappingRule, MappingTransform } from "@/connectors/mapping-rules";

const transformTypes = [
  "identity",
  "constant",
  "rename",
  "formatDate",
  "numberFormat",
  "round",
  "uppercase",
  "lowercase",
  "trim",
  "concat",
  "split",
  "regexExtract",
  "lookup",
  "conditional",
  "currencyConvert",
  "sumLineItems",
  "countLineItems",
  "defaultIfEmpty",
  "expression",
] as const satisfies readonly MappingTransform["type"][];

function initialTransform(type: MappingTransform["type"], sourcePath?: string): MappingTransform {
  switch (type) {
    case "identity": return { type };
    case "constant": return { type, value: "" };
    case "rename": return { type, from: "source", to: "target" };
    case "formatDate": return { type, format: "iso-date" };
    case "numberFormat": return { type, decimals: 2, grouping: false };
    case "round": return { type, decimals: 0, mode: "round" };
    case "uppercase":
    case "lowercase":
    case "trim":
    case "countLineItems": return { type };
    case "concat": return { type, sourcePaths: sourcePath ? [sourcePath] : [], separator: "" };
    case "split": return { type, separator: "," };
    case "regexExtract": return { type, pattern: ".*", group: 0 };
    case "lookup": return {
      type,
      tableId: "00000000-0000-4000-8000-000000000000",
      defaultValue: "",
    };
    case "conditional": return {
      type,
      operator: "equals",
      compareValue: "",
      thenValue: "",
      elseValue: "",
    };
    case "currencyConvert": return { type, rate: 1, decimals: 2 };
    case "sumLineItems": return { type };
    case "defaultIfEmpty": return { type, value: "" };
    case "expression": return { type, expression: "fields.total" };
  }
}

interface MappingEditorProps {
  connectionId: string;
  connectionName: string;
  connectorName: string;
  templates: Array<{ id: string; key: string; version: number }>;
  templateId: string;
  templateKey: string;
  templateVersion: number;
  sourceFields: string[];
  destinationFields: string[];
  lookupTables: Array<{ id: string; name: string }>;
  canManage: boolean;
  initialRules: MappingRule[];
  versions: Array<{
    id: string;
    version: number;
    status: string;
    createdAt: string;
    rules: MappingRule[];
  }>;
}

export function MappingEditor(props: MappingEditorProps) {
  const router = useRouter();
  const [rules, setRules] = useState(props.initialRules);
  const [selectedSource, setSelectedSource] = useState<string>();
  const [newDestination, setNewDestination] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number>();
  const [draftOriginVersion, setDraftOriginVersion] = useState<number>();
  const [activatingId, setActivatingId] = useState<string>();
  const [compareVersion, setCompareVersion] = useState<number>();
  const [message, setMessage] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [preview, setPreview] = useState<{
    previews: Array<{ runId: string; fields: Record<string, unknown> }>;
    destinationFields: string[];
    unmappedRequired: string[];
    typeMismatches: Array<{ runId: string; message: string }>;
  }>();
  const [dryRunResults, setDryRunResults] = useState<Record<string, {
    supported: boolean;
    request?: unknown;
    response?: unknown;
    message?: string;
    mappingSnapshot: string;
  }>>({});
  const [dryRunBusy, setDryRunBusy] = useState<string>();
  const [testingConnection, setTestingConnection] = useState(false);
  const [connectionHealth, setConnectionHealth] = useState<{
    ok: boolean;
    status: string;
    consecutiveFailures: number;
    error: { title: string; cause: string; fix: string } | null;
    notificationError?: string;
  }>();
  const [suggestions, setSuggestions] = useState<Array<{
    sourcePath: string;
    destinationPath: string;
    reason: string;
  }>>([]);
  const [destinationFields, setDestinationFields] = useState(props.destinationFields);
  const [transformDrafts, setTransformDrafts] = useState<Record<string, string>>({});

  function addDestination(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!props.canManage) return;
    const destination = newDestination.trim();
    if (!destination) return;
    setDestinationFields((current) => current.includes(destination) ? current : [...current, destination]);
    setNewDestination("");
  }

  function connectFields(destinationPath: string, sourcePath = selectedSource) {
    if (!props.canManage || !sourcePath) return;
    setRules((current) => [
      ...current.filter((rule) => rule.destinationPath !== destinationPath),
      {
        sourcePath,
        destinationPath,
        transform: { type: "identity" },
      },
    ]);
    setSelectedSource(undefined);
  }

  function dropSource(event: React.DragEvent<HTMLButtonElement>, destinationPath: string) {
    event.preventDefault();
    if (!props.canManage) return;
    const sourcePath = event.dataTransfer.getData("text/plain");
    if (sourcePath && props.sourceFields.includes(sourcePath)) {
      connectFields(destinationPath, sourcePath);
    }
  }

  function updateTransform(rule: MappingRule, rawTransform: string) {
    setTransformDrafts((current) => ({ ...current, [rule.destinationPath]: rawTransform }));
    try {
      const parsed = mappingTransformSchema.safeParse(JSON.parse(rawTransform) as unknown);
      if (!parsed.success) return;
      setRules((current) => current.map((entry) => entry.destinationPath === rule.destinationPath
        ? { ...entry, transform: parsed.data }
        : entry));
    } catch {
      return;
    }
  }

  async function save() {
    if (!props.canManage) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const validatedRules = rules.map((rule) => {
        const draft = transformDrafts[rule.destinationPath];
        if (draft === undefined) return rule;
        let value: unknown;
        try {
          value = JSON.parse(draft) as unknown;
        } catch {
          throw new Error(`Transform JSON for ${rule.destinationPath} is invalid.`);
        }
        const parsed = mappingTransformSchema.safeParse(value);
        if (!parsed.success) throw new Error(`Transform configuration for ${rule.destinationPath} is invalid.`);
        return { ...rule, transform: parsed.data };
      });
      const response = await fetch(`/api/connections/${props.connectionId}/mappings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: props.templateId,
          templateVersion: props.templateVersion,
          rules: validatedRules,
        }),
      });
      const result = await response.json() as { version?: number; error?: string };
      if (!response.ok || typeof result.version !== "number") {
        throw new Error(result.error ?? "Unable to save mapping.");
      }
      setSavedVersion(result.version);
      setDraftOriginVersion(undefined);
      setRules(validatedRules);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save mapping.");
    } finally {
      setSaving(false);
    }
  }

  async function activateVersion(version: (typeof props.versions)[number]) {
    if (!props.canManage || version.status === "active") return;
    if (!window.confirm(`Activate mapping v${version.version} for ${props.connectionName}?`)) return;
    setActivatingId(version.id);
    setError("");
    setMessage("");
    try {
      const response = await fetch(
        `/api/connections/${props.connectionId}/mappings/${version.id}/activate`,
        { method: "POST" },
      );
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to activate mapping.");
      setMessage(`Mapping v${version.version} is now active.`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to activate mapping.");
    } finally {
      setActivatingId(undefined);
    }
  }

  async function previewMapping() {
    setPreviewing(true);
    setError("");
    try {
      const response = await fetch(
        `/api/connections/${props.connectionId}/mappings/preview`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            templateId: props.templateId,
            templateVersion: props.templateVersion,
            rules,
          }),
        },
      );
      const result = await response.json() as {
        error?: string;
        previews?: Array<{ runId: string; fields: Record<string, unknown> }>;
        destinationFields?: string[];
        unmappedRequired?: string[];
        typeMismatches?: Array<{ runId: string; message: string }>;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to preview mapping.");
      setPreview({
        previews: result.previews ?? [],
        destinationFields: result.destinationFields ?? [],
        unmappedRequired: result.unmappedRequired ?? [],
        typeMismatches: result.typeMismatches ?? [],
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to preview mapping.");
    } finally {
      setPreviewing(false);
    }
  }

  async function dryRun(runId: string) {
    setDryRunBusy(runId);
    setError("");
    try {
      const response = await fetch(
        `/api/connections/${props.connectionId}/mappings/dry-run`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            runId,
            templateId: props.templateId,
            templateVersion: props.templateVersion,
            rules,
          }),
        },
      );
      const result = await response.json() as {
        error?: string;
        supported?: boolean;
        request?: unknown;
        response?: unknown;
        message?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to dry-run connector request.");
      setDryRunResults((current) => ({
        ...current,
        [runId]: {
          ...result,
          supported: result.supported === true,
          mappingSnapshot: JSON.stringify(rules),
        },
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to dry-run connector request.");
    } finally {
      setDryRunBusy(undefined);
    }
  }

  async function testConnection() {
    setTestingConnection(true);
    setError("");
    try {
      const response = await fetch(`/api/connections/${props.connectionId}/test`, {
        method: "POST",
      });
      const result = await response.json() as {
        error?: string | { title: string; cause: string; fix: string } | null;
        ok?: boolean;
        status?: string;
        consecutiveFailures?: number;
        notificationError?: string;
      };
      if (!response.ok) {
        throw new Error(typeof result.error === "string" ? result.error : "Unable to test connection.");
      }
      setConnectionHealth({
        ok: result.ok === true,
        status: result.status ?? "unknown",
        consecutiveFailures: result.consecutiveFailures ?? 0,
        error: typeof result.error === "object" ? result.error : null,
        notificationError: result.notificationError,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to test connection.");
    } finally {
      setTestingConnection(false);
    }
  }

  async function suggestMappings() {
    setSuggesting(true);
    setError("");
    setSuggestions([]);
    try {
      const response = await fetch(
        `/api/connections/${props.connectionId}/mappings/suggest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sourceFields: props.sourceFields,
            destinationFields,
          }),
        },
      );
      const result = await response.json() as {
        error?: string;
        suggestions?: Array<{ sourcePath: string; destinationPath: string; reason: string }>;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to suggest mappings.");
      setSuggestions(result.suggestions ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to suggest mappings.");
    } finally {
      setSuggesting(false);
    }
  }

  function acceptSuggestion(suggestion: (typeof suggestions)[number]) {
    setRules((current) => [
      ...current.filter((rule) => rule.destinationPath !== suggestion.destinationPath),
      {
        sourcePath: suggestion.sourcePath,
        destinationPath: suggestion.destinationPath,
        transform: { type: "identity" },
      },
    ]);
    setSuggestions((current) => current.filter((item) =>
      item.sourcePath !== suggestion.sourcePath
      || item.destinationPath !== suggestion.destinationPath,
    ));
  }

  function restoreVersion(version: (typeof props.versions)[number]) {
    if (!props.canManage) return;
    setRules(version.rules);
    setTransformDrafts({});
    setSavedVersion(undefined);
    setDraftOriginVersion(version.version);
    setError("");
    setMessage(`Loaded v${version.version} as a draft. Save to create a new mapping version.`);
  }

  const latestVersion = props.versions[0];
  const comparedVersion = props.versions.find((version) => version.version === compareVersion);
  const differences = comparedVersion && latestVersion
    ? diffMappingRules(comparedVersion.rules, latestVersion.rules)
    : [];

  return (
    <section className="mapping-page">
      <div className="mapping-toolbar">
        <label>
          <span>Source template</span>
          <select
            value={props.templateId}
            onChange={(event) => {
              const next = new URL(window.location.href);
              next.searchParams.set("templateId", event.target.value);
              window.location.assign(next);
            }}
          >
            {props.templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.key} · v{template.version}
              </option>
            ))}
          </select>
        </label>
        <div className="mapping-version">
          <span>{props.connectorName}</span>
          <strong>{savedVersion ? `Saved draft v${savedVersion}` : "Draft mapping"}</strong>
          <Link href="/app/lookups">Manage lookup tables</Link>
          {props.canManage && (
            <button
              type="button"
              className="filter-reset"
              disabled={testingConnection}
              onClick={() => void testConnection()}
            >
              {testingConnection ? "Testing…" : "Test connection"}
            </button>
          )}
        </div>
      </div>
      {connectionHealth && (
        <p
          className={connectionHealth.ok ? "lookup-message" : "mapping-error"}
          role={connectionHealth.ok ? "status" : "alert"}
        >
          {connectionHealth.ok
            ? "Connection test passed. A health check is scheduled every six hours."
            : `${connectionHealth.error?.title ?? "Connection test failed"} (${connectionHealth.consecutiveFailures} consecutive failures; ${connectionHealth.status}). ${connectionHealth.error?.fix ?? ""}`}
          {connectionHealth.notificationError ? ` ${connectionHealth.notificationError}` : ""}
        </p>
      )}

      <div className="mapping-columns">
        <section className="mapping-panel" aria-labelledby="mapping-source-heading">
          <div className="mapping-panel-heading">
            <div><p>SOURCE</p><h2 id="mapping-source-heading">{props.templateKey}</h2></div>
            <span>{props.sourceFields.length} fields</span>
          </div>
          {props.sourceFields.length ? (
            <ul className="mapping-field-list">
              {props.sourceFields.map((path) => (
                <li key={path}>
                  <button
                    type="button"
                    className={selectedSource === path ? "selected" : ""}
                    aria-pressed={selectedSource === path}
                    draggable
                    style={{ paddingInlineStart: `${10 + (path.replaceAll("[]", "").split(".").length - 1) * 14}px` }}
                    onDragStart={(event) => event.dataTransfer.setData("text/plain", path)}
                    onClick={() => setSelectedSource(path)}
                  >
                    {path}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="mapping-hint">The selected template has no fields in its JSON schema.</p>}
        </section>

        <section className="mapping-panel" aria-labelledby="mapping-destination-heading">
          <div className="mapping-panel-heading">
            <div><p>DESTINATION</p><h2 id="mapping-destination-heading">{props.connectionName}</h2></div>
            <span>{destinationFields.length} fields</span>
          </div>
          {props.canManage && <form className="mapping-add-field" onSubmit={addDestination}>
            <label htmlFor="mapping-destination">Destination field</label>
            <input
              id="mapping-destination"
              value={newDestination}
              onChange={(event) => setNewDestination(event.target.value)}
              placeholder="e.g. invoice.total"
              maxLength={500}
            />
            <button type="submit" className="filter-reset">Add</button>
          </form>}
          {destinationFields.length ? (
            <ul className="mapping-field-list">
              {destinationFields.map((path) => {
                const mapped = rules.find((rule) => rule.destinationPath === path);
                return (
                  <li key={path}>
                    <button
                      type="button"
                      disabled={!props.canManage}
                      className={selectedSource ? "mapping-drop-target" : ""}
                      style={{ paddingInlineStart: `${10 + (path.split(".").length - 1) * 14}px` }}
                      onClick={() => connectFields(path)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => dropSource(event, path)}
                    >
                      <span>{path}</span>
                      <small>{mapped ? `← ${mapped.sourcePath}` : selectedSource ? "Select to map" : "Unmapped"}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mapping-hint">
              This connector has no fixed destination schema. Add the destination fields it accepts.
            </p>
          )}
        </section>
      </div>

      <section className="mapping-rules-panel">
        <div className="mapping-panel-heading">
          <div><p>FIELD CONNECTIONS</p><h2>Mapping rules</h2></div>
          <span>{rules.length} mapped</span>
        </div>
        {rules.length ? (
          <ul className="mapping-rules-list">
            {rules.map((rule) => {
              const lookupTransform = rule.transform.type === "lookup" ? rule.transform : null;
              return (
                <li key={`${rule.sourcePath}:${rule.destinationPath}`}>
                  <span>{rule.sourcePath ?? "(value from transform)"}</span>
                  <b aria-hidden="true">→</b>
                  <span>{rule.destinationPath}</span>
                  <div className="mapping-transform">
                    <span>Transform</span>
                    <select
                      aria-label={`Transform type for ${rule.destinationPath}`}
                      disabled={!props.canManage}
                      value={rule.transform.type}
                      onChange={(event) => {
                        const type = transformTypes.find((candidate) => candidate === event.target.value);
                        if (!type) return;
                        const transform = initialTransform(type, rule.sourcePath);
                        const transformJson = JSON.stringify(transform, null, 2);
                        setTransformDrafts((current) => ({
                          ...current,
                          [rule.destinationPath]: transformJson,
                        }));
                        setRules((current) => current.map((entry) =>
                          entry.destinationPath === rule.destinationPath
                            ? { ...entry, transform }
                            : entry,
                        ));
                      }}
                    >
                      {transformTypes.map((type) => <option key={type} value={type}>{type}</option>)}
                    </select>
                    <textarea
                      aria-label={`Transform configuration for ${rule.destinationPath}`}
                      disabled={!props.canManage}
                      rows={3}
                      spellCheck={false}
                      value={transformDrafts[rule.destinationPath] ?? JSON.stringify(rule.transform, null, 2)}
                      onChange={(event) => updateTransform(rule, event.target.value)}
                    />
                    {lookupTransform && (
                      <div className="mapping-transform">
                        <span>Lookup table</span>
                        <select
                          aria-label={`Lookup table for ${rule.destinationPath}`}
                          disabled={!props.canManage}
                          value={props.lookupTables.some((table) => table.id === lookupTransform.tableId)
                            ? lookupTransform.tableId
                            : ""}
                          onChange={(event) => updateTransform(rule, JSON.stringify({
                            ...lookupTransform,
                            tableId: event.target.value,
                          }, null, 2))}
                        >
                          <option value="" disabled>Select a lookup table</option>
                          {props.lookupTables.map((table) => (
                            <option key={table.id} value={table.id}>{table.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                  {props.canManage && (
                    <button
                      type="button"
                      aria-label={`Remove mapping to ${rule.destinationPath}`}
                      onClick={() => setRules((current) =>
                        current.filter((entry) => entry.destinationPath !== rule.destinationPath),
                      )}
                    >
                      Remove
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : <p className="mapping-hint">Choose a source field, then a destination field to connect them.</p>}
      </section>

      <section className="mapping-history">
        <h2>Saved versions</h2>
        {props.versions.length ? (
          <ol>
            {props.versions.map((version) => (
              <li key={version.version}>
                <strong>v{version.version}</strong>
                <span>{version.status}</span>
                <time dateTime={version.createdAt}>{new Date(version.createdAt).toLocaleString()}</time>
                {props.canManage && (
                  <>
                    <button type="button" className="filter-reset" onClick={() => restoreVersion(version)}>
                      Restore as new draft
                    </button>
                    <button
                      type="button"
                      className="filter-reset"
                      disabled={version.status === "active" || activatingId === version.id}
                      onClick={() => void activateVersion(version)}
                    >
                      {version.status === "active" ? "Active" : activatingId === version.id ? "Activating…" : "Activate"}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ol>
        ) : <p>No saved versions yet.</p>}
      </section>

      {props.versions.length > 1 && (
        <section className="mapping-version-diff">
          <label>
            <span>Compare an older version with latest v{latestVersion?.version}</span>
            <select
              value={compareVersion ?? ""}
              onChange={(event) => setCompareVersion(event.target.value ? Number(event.target.value) : undefined)}
            >
              <option value="">Choose version</option>
              {props.versions.slice(1).map((version) => (
                <option key={version.version} value={version.version}>v{version.version}</option>
              ))}
            </select>
          </label>
          {comparedVersion && (
            <div>
              <h3>Changes from v{comparedVersion.version} to v{latestVersion?.version}</h3>
              {differences.length ? (
                <ul>
                  {differences.map((difference) => (
                    <li key={difference.destinationPath}>
                      <strong>{difference.type}</strong>
                      <code>{difference.destinationPath}</code>
                      {difference.before && (
                        <code>{JSON.stringify({
                          sourcePath: difference.before.sourcePath,
                          transform: difference.before.transform,
                        })}</code>
                      )}
                      {difference.after && (
                        <code>{JSON.stringify({
                          sourcePath: difference.after.sourcePath,
                          transform: difference.after.transform,
                        })}</code>
                      )}
                    </li>
                  ))}
                </ul>
              ) : <p>No rule changes between these versions.</p>}
            </div>
          )}
        </section>
      )}

      {error && <p className="mapping-error" role="alert">{error}</p>}
      <section className="mapping-preview">
          <div className="mapping-panel-heading">
            <div><p>VALIDATION</p><h2>Live preview</h2></div>
            <button type="button" className="filter-reset" disabled={previewing} onClick={() => void previewMapping()}>
              {previewing ? "Previewing…" : "Preview last 5 approved runs"}
            </button>
          </div>
          {preview ? (
            preview.previews.length ? (
              <>
                {preview.unmappedRequired.length > 0 && (
                  <p className="mapping-error" role="alert">
                    Unmapped required destination fields: {preview.unmappedRequired.join(", ")}
                  </p>
                )}
                {preview.typeMismatches.map((mismatch) => (
                  <p key={mismatch.runId} className="mapping-error" role="alert">
                    {mismatch.runId}: {mismatch.message}
                  </p>
                ))}
                <ul className="mapping-preview-list">
                  {preview.previews.map((item) => (
                    <li key={item.runId}>
                      <strong>{item.runId}</strong>
                      <code>{JSON.stringify(item.fields)}</code>
                      <button
                        type="button"
                        className="filter-reset"
                        disabled={dryRunBusy === item.runId}
                        onClick={() => void dryRun(item.runId)}
                      >
                        {dryRunBusy === item.runId ? "Preparing…" : "Dry run destination request"}
                      </button>
                      {dryRunResults[item.runId]?.mappingSnapshot === JSON.stringify(rules) && (
                        <details className="mapping-dry-run-result">
                          <summary>
                            {dryRunResults[item.runId].supported
                              ? "Request preview (not sent)"
                              : "Dry run not supported"}
                          </summary>
                          {dryRunResults[item.runId].message && <p>{dryRunResults[item.runId].message}</p>}
                          {dryRunResults[item.runId].request !== undefined && (
                            <pre>{JSON.stringify(dryRunResults[item.runId].request, null, 2)}</pre>
                          )}
                          {dryRunResults[item.runId].response !== undefined && (
                            <pre>{JSON.stringify(dryRunResults[item.runId].response, null, 2)}</pre>
                          )}
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="mapping-hint">No approved runs are available for this template yet.</p>
          ) : <p className="mapping-hint">Preview mapping output from the latest approved runs without sending anything.</p>}
        </section>

      {props.canManage && (
        <section className="mapping-suggestions">
          <div className="mapping-panel-heading">
            <div><p>AI ASSISTANT</p><h2>Mapping suggestions</h2></div>
            <button type="button" className="filter-reset" disabled={suggesting} onClick={() => void suggestMappings()}>
              {suggesting ? "Suggesting…" : "Suggest mappings"}
            </button>
          </div>
          {suggestions.length ? (
            <ul>
              {suggestions.map((suggestion) => (
                <li key={`${suggestion.sourcePath}:${suggestion.destinationPath}`}>
                  <code>{suggestion.sourcePath} → {suggestion.destinationPath}</code>
                  <span>{suggestion.reason}</span>
                  <button type="button" className="filter-reset" onClick={() => acceptSuggestion(suggestion)}>Accept</button>
                  <button
                    type="button"
                    className="filter-reset"
                    onClick={() => setSuggestions((current) => current.filter((item) =>
                      item.sourcePath !== suggestion.sourcePath
                      || item.destinationPath !== suggestion.destinationPath,
                    ))}
                  >
                    Reject
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="mapping-hint">Suggestions are shown for acceptance; nothing is changed automatically.</p>}
        </section>
      )}

      {props.canManage && (
        <div className="mapping-save-row">
          {message && <p className="lookup-message" role="status">{message}</p>}
          {draftOriginVersion && <span>Draft restored from v{draftOriginVersion}</span>}
          <button type="button" className="app-primary" disabled={saving} onClick={save}>
            {saving ? "Saving…" : "Save as new version"}
          </button>
        </div>
      )}
    </section>
  );
}
