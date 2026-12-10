"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { templateFunctionGroups } from "@/templates/template-format";
import type { ExtractedField, ValidationIssue } from "@/extraction/types";
import {
  customTemplateRequestSchema,
  validateCustomTemplateSample,
  type CustomTemplateField,
} from "@/templates/custom-template";

type Field = CustomTemplateField;
type FieldType = Field["type"];
type Group = (typeof templateFunctionGroups)[number];
type TestedSample = {
  name: string;
  sourceHash: string;
  sourceText: string;
  data: unknown;
  fields: ExtractedField[];
  issues: ValidationIssue[];
  pageCount: number;
};

const initialField: Field = { key: "document_number", type: "string", description: "", required: true };

function normalizedKey(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
}

export function CustomTemplateBuilder() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [group, setGroup] = useState<Group>("general");
  const [fields, setFields] = useState<Field[]>([{ ...initialField }]);
  const [sample, setSample] = useState("{\n  \"document_number\": \"SYN-001\"\n}");
  const [sampleError, setSampleError] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [sampleFiles, setSampleFiles] = useState<File[]>([]);
  const [sampleResults, setSampleResults] = useState<TestedSample[]>([]);
  const [correctedSamples, setCorrectedSamples] = useState<Record<string, string>>({});
  const [saveAsExample, setSaveAsExample] = useState<Record<string, boolean>>({});
  const [testingSamples, setTestingSamples] = useState(false);

  function updateField(index: number, patch: Partial<Field>) {
    setFields((current) => current.map((field, position) =>
      position === index ? { ...field, ...patch } : field));
  }

  function moveField(index: number, direction: -1 | 1) {
    setFields((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const reordered = [...current];
      const currentField = reordered[index];
      const targetField = reordered[target];
      if (!currentField || !targetField) return current;
      reordered[index] = targetField;
      reordered[target] = currentField;
      return reordered;
    });
  }

  function testSample() {
    try {
      const result = validateCustomTemplateSample(JSON.parse(sample) as unknown, fields);
      setSampleError(result);
      setMessage(result ? "" : "Sample matches the required fields and types.");
      return !result;
    } catch {
      setSampleError("Sample must contain valid JSON.");
      setMessage("");
      return false;
    }
  }

  async function propose() {
    setError("");
    setMessage("");
    setProposing(true);
    try {
      const response = await fetch("/api/templates/propose", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ description }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to propose a template.");
      const parsed = customTemplateRequestSchema.safeParse(result);
      if (!parsed.success) throw new Error("The AI proposal did not match the template format.");
      setTitle(parsed.data.title);
      setDescription(parsed.data.description);
      setGroup(parsed.data.functionGroup);
      setFields(parsed.data.fields);
      setSample(JSON.stringify(Object.fromEntries(parsed.data.fields.map((field) => {
        const value = field.type === "number" || field.type === "integer"
          ? 0
          : field.type === "boolean"
            ? false
            : field.type === "enum"
              ? field.enumValues?.[0] ?? ""
              : field.type === "date"
                ? "2026-01-01"
                : "example";
        return [field.key, value];
      })), null, 2));
      setMessage("AI proposal ready. Review and edit the fields and sample before saving.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to propose a template.");
    } finally {
      setProposing(false);
    }
  }

  async function testSampleFiles() {
    setError("");
    setMessage("");
    setTestingSamples(true);
    try {
      const body = new FormData();
      body.append("template", JSON.stringify({ title, description, functionGroup: group, fields }));
      for (const file of sampleFiles) body.append("files", file);
      const response = await fetch("/api/templates/test-samples", { method: "POST", body });
      const result = await response.json() as { results?: TestedSample[]; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to test sample documents.");
      const results = result.results ?? [];
      setSampleResults(results);
      setCorrectedSamples(Object.fromEntries(results.map((item) => [
        item.sourceHash,
        JSON.stringify(item.data, null, 2),
      ])));
      setSaveAsExample({});
      setMessage(`Tested ${result.results?.length ?? 0} sample document(s). Review the extracted values and evidence.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to test sample documents.");
    } finally {
      setTestingSamples(false);
    }
  }

  async function save() {
    setError("");
    setMessage("");
    if (!testSample()) return;
    setPending(true);
    try {
      const examples = sampleResults
        .filter((item) => saveAsExample[item.sourceHash] && item.sourceText.trim())
        .map((item) => {
          const expectedOutput = JSON.parse(correctedSamples[item.sourceHash] ?? "");
          const validationError = validateCustomTemplateSample(expectedOutput, fields);
          if (validationError) throw new Error(`${item.name}: ${validationError}`);
          return {
            sourceHash: item.sourceHash,
            sourceText: item.sourceText,
            expectedOutput,
          };
        });
      const response = await fetch("/api/templates", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, description, functionGroup: group, fields, examples }),
      });
      const result = await response.json() as { key?: string; version?: number; error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to save template.");
      setMessage(`${result.key} v${result.version} saved as a private draft.`);
      router.push("/app/templates");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save template.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="custom-template-builder">
      <div className="custom-template-fields">
        <label>Template name<input value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>Description<textarea value={description} maxLength={500} onChange={(event) => setDescription(event.target.value)} /></label>
        <button
          type="button"
          className="filter-reset"
          disabled={proposing || !description.trim()}
          onClick={() => void propose()}
        >
          {proposing ? "Proposing…" : "Propose schema with AI"}
        </button>
        <label>Function group
          <select value={group} onChange={(event) => setGroup(event.target.value as Group)}>
            {templateFunctionGroups.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <div className="custom-template-field-list">
          <h2>Fields</h2>
          {fields.map((field, index) => (
            <fieldset key={index}>
              <legend>Field {index + 1}</legend>
              <label>Field name
                <input value={field.key} maxLength={64} onChange={(event) => updateField(index, { key: normalizedKey(event.target.value) })} />
              </label>
              <label>Type
                <select value={field.type} onChange={(event) => {
                  const type = event.target.value as FieldType;
                  updateField(index, {
                    type,
                    enumValues: type === "enum" ? field.enumValues ?? ["option_1"] : undefined,
                  });
                }}>
                  {(["string", "number", "integer", "boolean", "date", "enum"] as const).map((type) =>
                    <option key={type} value={type}>{type}</option>)}
                </select>
              </label>
              {field.type === "enum" && (
                <label>Allowed values (comma-separated)
                  <input
                    value={field.enumValues?.join(", ") ?? ""}
                    onChange={(event) => updateField(index, {
                      enumValues: event.target.value.split(",").map((value) => value.trim()).filter(Boolean),
                    })}
                  />
                </label>
              )}
              <label>Description
                <input value={field.description} maxLength={300} onChange={(event) => updateField(index, { description: event.target.value })} />
              </label>
              <label className="custom-template-required">
                <input type="checkbox" checked={field.required} onChange={(event) => updateField(index, { required: event.target.checked })} />
                Required
              </label>
              <div className="custom-template-order">
                <button type="button" className="filter-reset" disabled={index === 0} onClick={() => moveField(index, -1)}>Move up</button>
                <button type="button" className="filter-reset" disabled={index === fields.length - 1} onClick={() => moveField(index, 1)}>Move down</button>
              </div>
              {fields.length > 1 && <button type="button" className="filter-reset" onClick={() => setFields((current) => current.filter((_, position) => position !== index))}>Remove field</button>}
            </fieldset>
          ))}
          <button type="button" className="filter-reset" disabled={fields.length >= 100} onClick={() => setFields((current) => [...current, { ...initialField, key: `field_${current.length + 1}` }])}>Add field</button>
        </div>
      </div>
      <div className="custom-template-sample">
        <h2>Test with sample JSON</h2>
        <p>Correct your example values here. Saving creates a private, versioned draft.</p>
        <textarea aria-label="Sample JSON" value={sample} onChange={(event) => setSample(event.target.value)} />
        <button type="button" className="filter-reset" onClick={testSample}>Validate sample</button>
        <label>Sample documents (1–3 files, max 25 MB each)
          <input
            aria-label="Sample documents"
            type="file"
            multiple
            accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.csv,application/pdf,image/jpeg,image/png,image/tiff,text/csv"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              setSampleFiles(files);
              setSampleResults([]);
              setError(files.length > 3
                ? "Choose no more than three sample documents."
                : files.some((file) => file.size > 25 * 1024 * 1024)
                  ? "Each sample document must be no larger than 25 MB."
                  : "");
            }}
          />
        </label>
        <button
          type="button"
          className="filter-reset"
          disabled={testingSamples || sampleFiles.length < 1 || sampleFiles.length > 3
            || sampleFiles.some((file) => file.size > 25 * 1024 * 1024)}
          onClick={() => void testSampleFiles()}
        >
          {testingSamples ? "Testing samples…" : "Extract sample documents"}
        </button>
        {sampleResults.map((result) => (
          <article className="template-sample-result" key={`${result.name}:${result.pageCount}`}>
            <h3>{result.name}</h3>
            <p>{result.pageCount} page(s)</p>
            {result.issues.map((issue, index) => (
              <p className={issue.severity === "error" ? "mapping-error" : "mapping-hint"} key={`${issue.path}:${index}`}>
                {issue.message}
              </p>
            ))}
            <h4>Extracted values</h4>
            <label>Corrected extraction JSON
              <textarea
                aria-label={`Corrected extraction for ${result.name}`}
                value={correctedSamples[result.sourceHash] ?? JSON.stringify(result.data, null, 2)}
                onChange={(event) => setCorrectedSamples((current) => ({
                  ...current,
                  [result.sourceHash]: event.target.value,
                }))}
              />
            </label>
            <label className="custom-template-required">
              <input
                type="checkbox"
                checked={Boolean(saveAsExample[result.sourceHash])}
                disabled={!result.sourceText}
                onChange={(event) => setSaveAsExample((current) => ({
                  ...current,
                  [result.sourceHash]: event.target.checked,
                }))}
              />
              Save this reviewed result as a future extraction example
            </label>
            <details>
              <summary>Source text used to select examples</summary>
              <pre>{result.sourceText || "No text evidence was returned for this sample."}</pre>
            </details>
            <details>
              <summary>Field evidence and page coordinates</summary>
              <pre>{JSON.stringify(result.fields, null, 2)}</pre>
            </details>
          </article>
        ))}
        {sampleError && <p className="mapping-error" role="alert">{sampleError}</p>}
        {message && <p className="lookup-message" role="status">{message}</p>}
        {error && <p className="mapping-error" role="alert">{error}</p>}
        <button type="button" className="app-primary" disabled={pending} onClick={() => void save()}>
          {pending ? "Saving…" : "Save private template"}
        </button>
      </div>
    </section>
  );
}
