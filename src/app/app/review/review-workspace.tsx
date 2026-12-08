"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Check, ChevronLeft, ChevronRight, Download, X } from "lucide-react";

export interface ReviewField {
  path: string;
  value: string | number | boolean | null;
  confidence: number;
  page: number | null;
  bbox: [number, number, number, number] | null;
  sourceText: string | null;
}

export interface ReviewHistoryEntry {
  status: string;
  createdAt: string;
  corrections: string;
}

interface ReviewWorkspaceProps {
  runId: string;
  documentName: string;
  contentType: string;
  status: string;
  fields: ReviewField[];
  history: ReviewHistoryEntry[];
}

function fieldText(value: string | number | boolean | null) {
  return value === null ? "" : String(value);
}

function fieldClass(confidence: number) {
  if (confidence >= 0.8) return "review-confidence high";
  if (confidence >= 0.5) return "review-confidence medium";
  return "review-confidence low";
}

export function ReviewWorkspace({
  runId,
  documentName,
  contentType,
  status,
  fields,
  history,
}: ReviewWorkspaceProps) {
  const router = useRouter();
  const initialValues = useMemo(
    () => Object.fromEntries(fields.map((field) => [field.path, fieldText(field.value)])),
    [fields],
  );
  const [values, setValues] = useState(initialValues);
  const [activePage, setActivePage] = useState(1);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pages = useMemo(
    () => [...new Set(fields.flatMap((field) => field.page ? [field.page] : []))].sort((a, b) => a - b),
    [fields],
  );
  const visibleEvidence = fields.filter((field) => field.page === activePage && field.bbox);

  const saveReview = useCallback(async (nextStatus: "approved" | "rejected") => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const corrections: Record<string, string | number | boolean | null> = {};
      for (const field of fields) {
        const text = values[field.path] ?? "";
        let value: string | number | boolean | null = text;
        if (typeof field.value === "number") {
          value = Number(text);
          if (!Number.isFinite(value)) throw new Error(`${field.path} must be a valid number.`);
        } else if (typeof field.value === "boolean") {
          if (text !== "true" && text !== "false") {
            throw new Error(`${field.path} must be true or false.`);
          }
          value = text === "true";
        } else if (field.value === null && text === "") {
          value = null;
        }
        if (JSON.stringify(value) !== JSON.stringify(field.value)) corrections[field.path] = value;
      }

      const response = await fetch(`/api/extractions/${runId}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus, corrections }),
      });
      const result = await response.json() as { error?: string; changedFields?: number };
      if (!response.ok) throw new Error(result.error ?? "Unable to save review.");
      setMessage(`${nextStatus === "approved" ? "Approved" : "Rejected"} with ${result.changedFields ?? 0} field correction(s).`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save review.");
    } finally {
      setSaving(false);
    }
  }, [fields, runId, router, values]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.ctrlKey || event.key !== "Enter") return;
      event.preventDefault();
      void saveReview(event.shiftKey ? "rejected" : "approved");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [saveReview]);

  return (
    <main className="app-content review-content">
      <div className="app-heading">
        <div><p>EXTRACTION REVIEW</p><h1>{documentName}</h1></div>
        <div>
          <span className="document-status">{status.replaceAll("_", " ")}</span>
          {status === "approved" && (
            <span className="export-format-links" aria-label="Export approved extraction">
              {(["json", "csv", "xlsx"] as const).map((format) => (
                <a
                  key={format}
                  href={`/api/extractions/${runId}/export?format=${format}`}
                  aria-label={`Export as ${format.toUpperCase()}`}
                >
                  <Download size={15} /> {format.toUpperCase()}
                </a>
              ))}
            </span>
          )}
        </div>
      </div>
      {message && <p className="review-message" role="status">{message}</p>}
      {error && <p className="upload-error" role="alert">{error}</p>}

      <div className="review-workspace">
        <section className="review-source" aria-label="Source document">
          <div className="review-source-heading">
            <h2>Source document</h2>
            <div className="review-page-controls" aria-label="Evidence pages">
              <button
                type="button"
                aria-label="Previous evidence page"
                disabled={!pages.length || activePage <= pages[0]!}
                onClick={() => setActivePage((page) => pages[Math.max(0, pages.indexOf(page) - 1)] ?? page)}
              >
                <ChevronLeft size={16} />
              </button>
              <span>Page {activePage}{pages.length ? ` of ${pages.at(-1)}` : ""}</span>
              <button
                type="button"
                aria-label="Next evidence page"
                disabled={!pages.length || activePage >= pages.at(-1)!}
                onClick={() => setActivePage((page) => pages[Math.min(pages.length - 1, pages.indexOf(page) + 1)] ?? page)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
          {contentType === "application/pdf"
            ? <div className="review-viewer-stage">
              <iframe
                key={`${runId}-${activePage}`}
                title={`PDF preview of ${documentName}, page ${activePage}`}
                src={`/api/extractions/${runId}/preview#page=${activePage}&toolbar=0&navpanes=0`}
              />
              {visibleEvidence.map((field) => (
                <span
                  className="review-highlight"
                  key={field.path}
                  style={{
                    left: `${field.bbox![0] * 100}%`,
                    top: `${field.bbox![1] * 100}%`,
                    width: `${(field.bbox![2] - field.bbox![0]) * 100}%`,
                    height: `${Math.max(field.bbox![3] - field.bbox![1], 0.015) * 100}%`,
                  }}
                  title={field.path}
                />
              ))}
            </div>
            : contentType === "image/jpeg" || contentType === "image/png"
              ? <div className="review-viewer-stage review-image-stage">
                <Image
                  src={`/api/extractions/${runId}/preview`}
                  alt={`Preview of ${documentName}`}
                  width={800}
                  height={1000}
                  unoptimized
                />
                {visibleEvidence.map((field) => (
                  <span
                    className="review-highlight"
                    key={field.path}
                    style={{
                      left: `${field.bbox![0] * 100}%`,
                      top: `${field.bbox![1] * 100}%`,
                      width: `${(field.bbox![2] - field.bbox![0]) * 100}%`,
                      height: `${Math.max(field.bbox![3] - field.bbox![1], 0.015) * 100}%`,
                    }}
                    title={field.path}
                  />
                ))}
              </div>
              : <div className="review-preview-unavailable">Inline preview is not available for this file type.</div>}
          <p className="review-source-hint">Highlighted boxes show extraction evidence. Select a field to jump to its page.</p>
        </section>

        <section className="review-fields" aria-label="Extracted fields">
          <h2>Extracted fields</h2>
          {fields.length === 0
            ? <p className="review-preview-unavailable">This run has no extracted fields.</p>
            : fields.map((field) => (
              <label className="review-field" key={field.path} onFocus={() => {
                if (field.page) setActivePage(field.page);
              }}>
                <span className="review-field-heading">
                  <strong>{field.path}</strong>
                  <span className={fieldClass(field.confidence)}>
                    {Math.round(field.confidence * 100)}% confidence
                  </span>
                </span>
                <input
                  aria-label={field.path}
                  value={values[field.path] ?? ""}
                  disabled={saving || status === "rejected"}
                  onChange={(event) => setValues((current) => ({
                    ...current,
                    [field.path]: event.currentTarget.value,
                  }))}
                />
                <span className="review-field-evidence">
                  {field.sourceText ? `Source: “${field.sourceText}”` : "No source text was returned"}
                  {field.page ? ` · Page ${field.page}` : ""}
                </span>
              </label>
            ))}
          <div className="review-actions">
            <button type="button" className="review-reject" disabled={saving || status === "rejected"} onClick={() => void saveReview("rejected")}>
              <X size={16} /> Reject <kbd>Ctrl+Shift+Enter</kbd>
            </button>
            <button type="button" className="app-primary" disabled={saving || status === "rejected"} onClick={() => void saveReview("approved")}>
              <Check size={16} /> Approve <kbd>Ctrl+Enter</kbd>
            </button>
          </div>
        </section>
      </div>

      <section className="review-history" aria-label="Correction history">
        <h2>Correction history</h2>
        {history.length === 0
          ? <p>No previous review actions.</p>
          : <ol>{history.map((entry, index) => (
            <li key={`${entry.createdAt}-${index}`}>
              <div><strong>{entry.status}</strong><time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></div>
              <pre>{entry.corrections}</pre>
            </li>
          ))}</ol>}
      </section>
    </main>
  );
}
