"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, FileUp, LoaderCircle, Upload } from "lucide-react";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";
import { sha256File } from "@/storage/file-hash";

type DocumentRow = {
  id: string;
  name: string;
  status: string;
  contentType: string | null;
  parentDocumentId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  hasChildren: boolean;
  createdAt: string;
  classificationSuggestions?: Array<{
    templateId: string;
    templateKey: string;
    version: number;
    confidence: number;
  }>;
  approvedRunId: string | null;
};

type TemplateOption = {
  id: string;
  key: string;
  version: number;
};

type DocumentListResponse = {
  documents: DocumentRow[];
  templates: TemplateOption[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
};

type UploadItem = {
  id: string;
  file: File;
  status: string;
  progress: number;
};

type UploadInitialization = {
  duplicate?: DocumentRow;
  documentId?: string;
  uploadUrl?: string;
};

type UploadCompletion = {
  duplicate?: DocumentRow;
  document?: DocumentRow;
};

type ClassificationResponse = {
  status?: "classified" | "needs_template";
  selected?: { templateId: string; templateKey: string; version: number };
  suggestions?: Array<{ templateKey: string; version: number }>;
  error?: string;
};

type SplitPage = { page: number; text: string };
type SplitRange = { start: number; end: number };

let uploadSequence = 0;

function displayDate(value: string) {
  return new Date(value).toLocaleString();
}

function statusClass(status: string) {
  const normalized = status.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  return `document-status status-${normalized}`;
}

export function DocumentsPanel({ title }: { title: string }) {
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [templateOptions, setTemplateOptions] = useState<TemplateOption[]>([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 25, total: 0, totalPages: 0 });
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [autoDetect, setAutoDetect] = useState(false);
  const [selectedTemplates, setSelectedTemplates] = useState<Record<string, string>>({});
  const [startingExtraction, setStartingExtraction] = useState<string | null>(null);
  const [splitTarget, setSplitTarget] = useState<DocumentRow | null>(null);
  const [splitPages, setSplitPages] = useState<SplitPage[]>([]);
  const [splitRangeText, setSplitRangeText] = useState("");
  const [splitError, setSplitError] = useState("");
  const [splitting, setSplitting] = useState(false);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [templateFilter, setTemplateFilter] = useState("");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const queryString = useMemo(() => {
    const query = new URLSearchParams({ page: String(page), pageSize: "25" });
    if (statusFilter) query.set("status", statusFilter);
    if (templateFilter) query.set("templateId", templateFilter);
    if (fromFilter) query.set("from", fromFilter);
    if (toFilter) query.set("to", toFilter);
    return query.toString();
  }, [fromFilter, page, statusFilter, templateFilter, toFilter]);

  useEffect(() => {
    let active = true;
    let requestInFlight = false;
    const controller = new AbortController();
    const refresh = async (showLoading: boolean) => {
      if (requestInFlight) return;
      requestInFlight = true;
      if (showLoading) setLoading(true);
      try {
        const response = await fetch(`/api/documents?${queryString}`, { signal: controller.signal });
        const body = await response.json() as DocumentListResponse & { error?: string };
        if (!response.ok) throw new Error(body.error ?? "Unable to load documents.");
        if (active) {
          setDocuments(body.documents);
          setTemplateOptions(body.templates);
          setPagination(body.pagination);
          if (body.pagination.page !== page) setPage(body.pagination.page);
          setError(null);
        }
      } catch (cause) {
        if (active && !(cause instanceof Error && cause.name === "AbortError")) {
          setError(cause instanceof Error ? cause.message : "Unable to load documents.");
        }
      } finally {
        requestInFlight = false;
        if (active && showLoading) setLoading(false);
      }
    };

    void refresh(true);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(false);
    }, 5_000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
    };
  }, [page, queryString, reloadToken]);

  function updateUpload(id: string, change: Partial<UploadItem>) {
    setUploads((current) => current.map((item) => item.id === id ? { ...item, ...change } : item));
  }

  function uploadWithProgress(url: string, file: File, id: string) {
    return new Promise<void>((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("PUT", url);
      request.setRequestHeader("Content-Type", file.type);
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          updateUpload(id, { progress: Math.round((event.loaded / event.total) * 100) });
        }
      };
      request.onload = () => {
        if (request.status >= 200 && request.status < 300) resolve();
        else reject(new Error("Object storage rejected the upload."));
      };
      request.onerror = () => reject(new Error("Network error while uploading the file."));
      request.send(file);
    });
  }

  async function processFile(item: UploadItem) {
    const { file, id } = item;
    if (file.size > MAX_UPLOAD_BYTES) throw new Error("Files must be 25 MB or smaller.");
    if (!ALLOWED_UPLOAD_TYPES.includes(file.type as typeof ALLOWED_UPLOAD_TYPES[number])) {
      throw new Error("This file type is not supported.");
    }

    updateUpload(id, { status: "Calculating checksum", progress: 0 });
    const sha256 = await sha256File(file);
    const details = { name: file.name, contentType: file.type, size: file.size, sha256 };
    const initializationResponse = await fetch("/api/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
    const initialization = await initializationResponse.json() as UploadInitialization & { error?: string };
    if (!initializationResponse.ok) throw new Error(initialization.error ?? "Unable to start upload.");
    if (initialization.duplicate) {
      updateUpload(id, { status: "Duplicate already in workspace", progress: 100 });
      return;
    }
    if (!initialization.documentId || !initialization.uploadUrl) {
      throw new Error("Upload service returned an invalid response.");
    }

    updateUpload(id, { status: "Uploading", progress: 0 });
    await uploadWithProgress(initialization.uploadUrl, file, id);
    updateUpload(id, { status: "Verifying", progress: 100 });
    const completionResponse = await fetch(`/api/documents/${initialization.documentId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(details),
    });
    const completion = await completionResponse.json() as UploadCompletion & { error?: string };
    if (!completionResponse.ok) throw new Error(completion.error ?? "Unable to finish upload.");
    updateUpload(id, {
      status: completion.duplicate ? "Duplicate already in workspace" : "Uploaded",
      progress: 100,
    });
    if (!completion.duplicate && autoDetect) {
      try {
        updateUpload(id, { status: "Detecting document type", progress: 100 });
        const classificationResponse = await fetch("/api/documents/classify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ documentId: initialization.documentId }),
        });
        const classification = await classificationResponse.json() as ClassificationResponse;
        if (!classificationResponse.ok) {
          throw new Error(classification.error ?? "Unable to classify document.");
        }
        if (classification.status === "needs_template") {
          const suggestions = classification.suggestions?.map((item) => item.templateKey).join(", ");
          updateUpload(id, {
            status: suggestions ? `Needs template · suggestions: ${suggestions}` : "Needs template",
            progress: 100,
          });
          return;
        }
        if (!classification.selected) throw new Error("Classifier returned no selected template.");
        const extractionResponse = await fetch("/api/extractions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            documentId: initialization.documentId,
            templateId: classification.selected.templateId,
          }),
        });
        const extraction = await extractionResponse.json() as { error?: string };
        if (!extractionResponse.ok) {
          throw new Error(extraction.error ?? "Unable to queue extraction.");
        }
        updateUpload(id, {
          status: `Classified as ${classification.selected.templateKey}; extraction queued`,
          progress: 100,
        });
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : "Automatic detection failed.";
        updateUpload(id, { status: `Uploaded; automatic detection failed: ${reason}`, progress: 100 });
      }
    }
  }

  async function addFiles(fileList: FileList | File[]) {
    const items = Array.from(fileList).map((file) => ({
      id: `upload-${Date.now()}-${uploadSequence++}`,
      file,
      status: "Queued",
      progress: 0,
    }));
    if (items.length === 0) return;
    setError(null);
    setUploads((current) => [...items, ...current]);
    setUploading(true);
    try {
      for (const item of items) {
        try {
          await processFile(item);
        } catch (cause) {
          updateUpload(item.id, {
            status: cause instanceof Error ? cause.message : "Upload failed.",
            progress: 0,
          });
        }
      }
      setReloadToken((current) => current + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to refresh documents.");
    } finally {
      setUploading(false);
    }
  }

  async function startExtraction(documentId: string) {
    const templateId = selectedTemplates[documentId];
    if (!templateId) {
      setError("Choose a template before starting extraction.");
      return;
    }
    setStartingExtraction(documentId);
    setError(null);
    try {
      const response = await fetch("/api/extractions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId, templateId }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to start extraction.");
      setReloadToken((current) => current + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to start extraction.");
    } finally {
      setStartingExtraction(null);
    }
  }

  async function openSplitDialog(document: DocumentRow) {
    setSplitTarget(document);
    setSplitPages([]);
    setSplitRangeText("");
    setSplitError("");
    try {
      const response = await fetch(`/api/documents/${document.id}/split`);
      const result = await response.json() as {
        pages?: SplitPage[];
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to inspect PDF pages.");
      const pages = result.pages ?? [];
      setSplitPages(pages);
      setSplitRangeText(pages.length > 1 ? `1-${pages.length}` : "");
      if (pages.length < 2) setSplitError("A PDF must have at least two pages to split.");
    } catch (cause) {
      setSplitError(cause instanceof Error ? cause.message : "Unable to inspect PDF pages.");
    }
  }

  async function splitDocument() {
    if (!splitTarget) return;
    setSplitError("");
    const ranges: SplitRange[] = [];
    for (const part of splitRangeText.split(",")) {
      const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(part);
      if (!match) {
        setSplitError("Enter page ranges such as 1-2, 3-4.");
        return;
      }
      ranges.push({ start: Number(match[1]), end: Number(match[2]) });
    }

    setSplitting(true);
    try {
      const response = await fetch(`/api/documents/${splitTarget.id}/split`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ranges }),
      });
      const result = await response.json() as {
        children?: Array<{ id: string; name: string }>;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to split PDF.");
      const children = result.children ?? [];
      let failedClassifications = 0;
      if (autoDetect) {
        for (const child of children) {
          try {
            const classificationResponse = await fetch("/api/documents/classify", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ documentId: child.id }),
            });
            const classification = await classificationResponse.json() as ClassificationResponse;
            if (!classificationResponse.ok) throw new Error(classification.error ?? "Classification failed.");
            if (classification.status !== "classified" || !classification.selected) continue;
            const extractionResponse = await fetch("/api/extractions", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                documentId: child.id,
                templateId: classification.selected.templateId,
              }),
            });
            if (!extractionResponse.ok) failedClassifications += 1;
          } catch {
            failedClassifications += 1;
          }
        }
      }
      setReloadToken((current) => current + 1);
      setSplitTarget(null);
      if (failedClassifications) {
        setError(`Split into ${children.length} documents; automatic detection failed for ${failedClassifications}.`);
      }
    } catch (cause) {
      setSplitError(cause instanceof Error ? cause.message : "Unable to split PDF.");
    } finally {
      setSplitting(false);
    }
  }

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>PRIMARY WORKSPACE</p><h1>{title}</h1></div>
        <button type="button" className="app-primary" disabled={uploading} onClick={() => inputRef.current?.click()}>
          <Upload size={17} /> Upload document
        </button>
      </div>
      <input
        ref={inputRef}
        id="document-file-input"
        className="upload-input"
        type="file"
        multiple
        disabled={uploading}
        accept={ALLOWED_UPLOAD_TYPES.join(",")}
        onChange={(event) => {
          if (event.currentTarget.files) void addFiles(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <label
        className={`upload-dropzone${uploading ? " disabled" : ""}`}
        htmlFor="document-file-input"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!uploading) void addFiles(event.dataTransfer.files);
        }}
      >
        <FileUp size={22} />
        <span>Drop files here or choose files to upload</span>
        <small>PDF, images, CSV or Excel · Up to 25 MB per file</small>
      </label>
      <label className="auto-detect-option">
        <input
          type="checkbox"
          checked={autoDetect}
          disabled={uploading}
          onChange={(event) => setAutoDetect(event.currentTarget.checked)}
        />
        Detect type automatically using the configured extraction provider
      </label>

      {error && <p className="upload-error" role="alert">{error}</p>}
      {uploads.length > 0 && (
        <section className="upload-queue" aria-label="Upload progress">
          {uploads.map(({ id, file, status, progress }) => (
            <article key={id}>
              <div><strong>{file.name}</strong><span>{status}</span></div>
              <progress max={100} value={progress} aria-label={`${file.name} upload progress`} />
            </article>
          ))}
        </section>
      )}

      <section className="document-list" aria-label="Documents">
        <div className="document-list-heading"><h2>Documents</h2>{loading && <LoaderCircle className="spin" size={18} />}</div>
        <div className="document-filters" aria-label="Document filters">
          <label>
            Status
            <select value={statusFilter} onChange={(event) => {
              setStatusFilter(event.currentTarget.value);
              setPage(1);
            }}>
              <option value="">All statuses</option>
              <option value="uploaded">Uploaded</option>
              <option value="queued">Queued</option>
              <option value="processing">Processing</option>
              <option value="needs_template">Needs template</option>
              <option value="extracted">Extracted</option>
              <option value="needs_review">Needs review</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="failed">Failed</option>
            </select>
          </label>
          <label>
            Template
            <select value={templateFilter} onChange={(event) => {
              setTemplateFilter(event.currentTarget.value);
              setPage(1);
            }}>
              <option value="">All templates</option>
              {templateOptions.map((template) => (
                <option key={template.id} value={template.id}>{template.key} · v{template.version}</option>
              ))}
            </select>
          </label>
          <label>From date<input type="date" value={fromFilter} onChange={(event) => {
            setFromFilter(event.currentTarget.value);
            setPage(1);
          }} /></label>
          <label>To date<input type="date" value={toFilter} onChange={(event) => {
            setToFilter(event.currentTarget.value);
            setPage(1);
          }} /></label>
          {(statusFilter || templateFilter || fromFilter || toFilter) && (
            <button type="button" className="filter-reset" onClick={() => {
              setStatusFilter("");
              setTemplateFilter("");
              setFromFilter("");
              setToFilter("");
              setPage(1);
            }}>Clear filters</button>
          )}
        </div>
        {!loading && documents.length === 0
          ? <div className="app-empty"><span className="empty-icon"><Upload size={26} /></span><h2>{statusFilter || templateFilter || fromFilter || toFilter ? "No documents match these filters" : "No documents yet"}</h2><p>{statusFilter || templateFilter || fromFilter || toFilter ? "Try changing or clearing the selected filters." : "Upload a PDF, image or spreadsheet to begin."}</p></div>
          : <ul>{documents.map((document) => (
            <li key={document.id}>
              <div><strong>{document.name}</strong><span>{displayDate(document.createdAt)}</span></div>
              <span className={statusClass(document.status)}>{document.status.replaceAll("_", " ")}</span>
              {document.status === "needs_template" && (
                <span className="document-template-action">
                  <select
                    aria-label={`Template for ${document.name}`}
                    value={selectedTemplates[document.id] ?? document.classificationSuggestions?.[0]?.templateId ?? ""}
                    onChange={(event) => setSelectedTemplates((current) => ({
                      ...current,
                      [document.id]: event.currentTarget.value,
                    }))}
                  >
                    <option value="">Choose template</option>
                    {templateOptions.map((template) => (
                      <option key={template.id} value={template.id}>{template.key} · v{template.version}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="filter-reset"
                    disabled={startingExtraction !== null}
                    onClick={() => void startExtraction(document.id)}
                  >
                    {startingExtraction === document.id ? "Starting…" : "Extract"}
                  </button>
                  {document.classificationSuggestions && document.classificationSuggestions.length > 0 && (
                    <small>
                      Suggested: {document.classificationSuggestions
                        .map((suggestion) => `${suggestion.templateKey} (${Math.round(suggestion.confidence * 100)}%)`)
                        .join(", ")}
                    </small>
                  )}
                </span>
              )}
              {document.contentType === "application/pdf" && !document.parentDocumentId && !document.hasChildren && (
                <button
                  type="button"
                  className="filter-reset"
                  onClick={() => void openSplitDialog(document)}
                >
                  Split PDF
                </button>
              )}
              {document.parentDocumentId && document.pageStart !== null && document.pageEnd !== null && (
                <small className="document-page-range">
                  Pages {document.pageStart}–{document.pageEnd}
                </small>
              )}
              {document.approvedRunId && (
                <span className="export-format-links" aria-label="Export approved extraction">
                  {(["json", "csv", "xlsx"] as const).map((format) => (
                    <a
                      key={format}
                      href={`/api/extractions/${document.approvedRunId}/export?format=${format}`}
                      aria-label={`Export ${document.name} as ${format.toUpperCase()}`}
                    >
                      {format.toUpperCase()}
                    </a>
                  ))}
                </span>
              )}
              <a href={`/api/documents/${document.id}/download`} aria-label={`Download ${document.name}`}><Download size={17} /></a>
            </li>
          ))}</ul>}
        <nav className="document-pagination" aria-label="Document pages">
          <span>{pagination.total} documents · Page {pagination.page} of {Math.max(pagination.totalPages, 1)}</span>
          <button type="button" aria-label="Previous page" disabled={pagination.page <= 1 || loading} onClick={() => setPage((current) => Math.max(current - 1, 1))}>
            <ChevronLeft size={16} /> Previous
          </button>
          <button type="button" aria-label="Next page" disabled={pagination.page >= pagination.totalPages || loading} onClick={() => setPage((current) => current + 1)}>
            Next <ChevronRight size={16} />
          </button>
        </nav>
      </section>
      {splitTarget && (
        <section className="pdf-split-dialog" role="dialog" aria-modal="true" aria-labelledby="pdf-split-title">
          <div className="pdf-split-heading">
            <div><p>DOCUMENT SPLITTER</p><h2 id="pdf-split-title">Split {splitTarget.name}</h2></div>
            <button type="button" className="filter-reset" disabled={splitting} onClick={() => setSplitTarget(null)}>Close</button>
          </div>
          <p>Assign every page to an ordered, non-overlapping range. Each range becomes a tenant-private child PDF.</p>
          <label>Page ranges
            <input
              aria-label="Page ranges"
              value={splitRangeText}
              onChange={(event) => setSplitRangeText(event.currentTarget.value)}
              placeholder="1-2, 3-4"
              disabled={splitting}
            />
          </label>
          <ol className="pdf-split-pages">
            {splitPages.map(({ page, text }) => <li key={page}><strong>Page {page}</strong><span>{text}</span></li>)}
          </ol>
          {splitError && <p className="upload-error" role="alert">{splitError}</p>}
          <button type="button" className="app-primary" disabled={splitting || splitPages.length < 2} onClick={() => void splitDocument()}>
            {splitting ? "Splitting…" : "Create child documents"}
          </button>
        </section>
      )}
    </main>
  );
}
