"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { mappingTransformSchema } from "@/connectors/mapping-rules";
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
  initialRules: MappingRule[];
  versions: Array<{ version: number; status: string; createdAt: string }>;
}

export function MappingEditor(props: MappingEditorProps) {
  const router = useRouter();
  const [rules, setRules] = useState(props.initialRules);
  const [selectedSource, setSelectedSource] = useState<string>();
  const [newDestination, setNewDestination] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number>();
  const [destinationFields, setDestinationFields] = useState(props.destinationFields);
  const [transformDrafts, setTransformDrafts] = useState<Record<string, string>>({});

  function addDestination(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const destination = newDestination.trim();
    if (!destination) return;
    setDestinationFields((current) => current.includes(destination) ? current : [...current, destination]);
    setNewDestination("");
  }

  function connectFields(destinationPath: string, sourcePath = selectedSource) {
    if (!sourcePath) return;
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
    setSaving(true);
    setError("");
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
      setRules(validatedRules);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save mapping.");
    } finally {
      setSaving(false);
    }
  }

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
        </div>
      </div>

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
          <form className="mapping-add-field" onSubmit={addDestination}>
            <label htmlFor="mapping-destination">Destination field</label>
            <input
              id="mapping-destination"
              value={newDestination}
              onChange={(event) => setNewDestination(event.target.value)}
              placeholder="e.g. invoice.total"
              maxLength={500}
            />
            <button type="submit" className="filter-reset">Add</button>
          </form>
          {destinationFields.length ? (
            <ul className="mapping-field-list">
              {destinationFields.map((path) => {
                const mapped = rules.find((rule) => rule.destinationPath === path);
                return (
                  <li key={path}>
                    <button
                      type="button"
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
                  <button
                    type="button"
                    aria-label={`Remove mapping to ${rule.destinationPath}`}
                    onClick={() => setRules((current) =>
                      current.filter((entry) => entry.destinationPath !== rule.destinationPath),
                    )}
                  >
                    Remove
                  </button>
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
              </li>
            ))}
          </ol>
        ) : <p>No saved versions yet.</p>}
      </section>

      <div className="mapping-save-row">
        {error && <p className="mapping-error" role="alert">{error}</p>}
        <button type="button" className="app-primary" disabled={saving} onClick={save}>
          {saving ? "Saving…" : "Save as new version"}
        </button>
      </div>
    </section>
  );
}
