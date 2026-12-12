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

type BulkUploadResult = {
  archive?: string;
  files?: Array<{
    name: string;
    status: "uploaded" | "duplicate" | "failed";
    documentId?: string;
    error?: string;
  }>;
  totals?: { uploaded: number; duplicates: number; failed: number };
  error?: string;
};

type ClassificationResponse = {
  status?: "classified" | "needs_template";
  selected?: { templateId: string; templateKey: string; version: number };
  suggestions?: Array<{ templateKey: string; version: number }>;
  error?: string;
};

type SplitPage = { page: number; text: string };
type SplitRange = {
  start: number;
  end: number;
  templateId?: string;
  templateKey?: string;
  confidence?: number;
  boundaryReason?: "template_change" | "separator" | "page_number_reset";
};
type SplitProposal = {
  providerAvailable: boolean;
  pages: Array<{
    page: number;
    kind: "template" | "continuation" | "blank" | "separator";
    source: "heading" | "model" | "signal";
    templateKey?: string;
    confidence: number;
  }>;
  ranges: SplitRange[];
};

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
  const [bulkUploading, setBulkUploading] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(0);
  const [bulkArchive, setBulkArchive] = useState<File | null>(null);
  const [bulkResults, setBulkResults] = useState<BulkUploadResult | null>(null);
  const [bulkError, setBulkError] = useState("");
  const [autoDetect, setAutoDetect] = useState(false);
  const [selectedTemplates, setSelectedTemplates] = useState<Record<string, string>>({});
  const [startingExtraction, setStartingExtraction] = useState<string | null>(null);
  const [splitTarget, setSplitTarget] = useState<DocumentRow | null>(null);
  const [splitPages, setSplitPages] = useState<SplitPage[]>([]);
  const [splitProposal, setSplitProposal] = useState<SplitProposal | null>(null);
  const [splitRangeText, setSplitRangeText] = useState("");
  const [splitError, setSplitError] = useState("");
  const [splitting, setSplitting] = useState(false);
  const [proposingBoundaries, setProposingBoundaries] = useState(false);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [templateFilter, setTemplateFilter] = useState("");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const bulkInputRef = useRef<HTMLInputElement>(null);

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

  function uploadBulkArchive(file: File, only?: string) {
    setBulkUploading(true);
    setBulkProgress(0);
    setBulkError("");
    setBulkResults(null);
    setBulkArchive(file);
    return new Promise<void>((resolve) => {
      const request = new XMLHttpRequest();
      const query = only ? `?only=${encodeURIComponent(only)}` : "";
      request.open("POST", `/api/documents/bulk${query}`);
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          setBulkProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      request.onload = () => {
        try {
          const result = JSON.parse(request.responseText) as BulkUploadResult;
          if (request.status < 200 || request.status >= 300) {
            throw new Error(result.error ?? "Unable to process ZIP upload.");
          }
          setBulkResults(result);
          setReloadToken((current) => current + 1);
        } catch (cause) {
          setBulkError(cause instanceof Error ? cause.message : "Unable to process ZIP upload.");
        } finally {
          setBulkUploading(false);
          resolve();
        }
      };
      request.onerror = () => {
        setBulkError("Network error while uploading the ZIP archive.");
        setBulkUploading(false);
        resolve();
      };
      request.onabort = () => {
        setBulkError("ZIP upload was cancelled.");
        setBulkUploading(false);
        resolve();
      };
      const form = new FormData();
      form.append("archive", file);
      request.send(form);
    });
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
    setSplitProposal(null);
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

  function updateProposalRanges(ranges: SplitRange[]) {
    setSplitProposal((current) => current ? { ...current, ranges } : current);
    setSplitRangeText(ranges.map(({ start, end }) => `${start}-${end}`).join(", "));
  }

  async function proposeBoundaries() {
    if (!splitTarget) return;
    setSplitError("");
    setProposingBoundaries(true);
    try {
      const response = await fetch(`/api/documents/${splitTarget.id}/split/classify`, { method: "POST" });
      const result = await response.json() as SplitProposal & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Unable to classify PDF pages.");
      setSplitProposal(result);
      updateProposalRanges(result.ranges);
      if (result.ranges.length < 2) {
        setSplitError("No confident document boundary was found. Adjust the page ranges manually.");
      }
    } catch (cause) {
      setSplitError(cause instanceof Error ? cause.message : "Unable to classify PDF pages.");
    } finally {
      setProposingBoundaries(false);
    }
  }

  function adjustProposalBoundary(index: number, end: number) {
    if (!splitProposal) return;
    const ranges = splitProposal.ranges.map((range) => ({ ...range }));
    const current = ranges[index];
    const next = ranges[index + 1];
    if (!current || !next) return;
    const minimum = current.start;
    const maximum = next.end - 1;
    const adjustedEnd = Math.max(minimum, Math.min(maximum, end));
    current.end = adjustedEnd;
    next.start = adjustedEnd + 1;
    updateProposalRanges(ranges);
  }

  function mergeProposalRange(index: number) {
    if (!splitProposal) return;
    const ranges = splitProposal.ranges.map((range) => ({ ...range }));
    const current = ranges[index];
    const next = ranges[index + 1];
    if (!current || !next) return;
    current.end = next.end;
    current.confidence = Math.min(current.confidence ?? 0, next.confidence ?? 0);
    current.boundaryReason = next.boundaryReason;
    if (current.templateId !== next.templateId) {
      delete current.templateId;
      delete current.templateKey;
    }
    ranges.splice(index + 1, 1);
    updateProposalRanges(ranges);
  }

  function splitProposalRange(index: number) {
    if (!splitProposal) return;
    const ranges = splitProposal.ranges.map((range) => ({ ...range }));
    const current = ranges[index];
    if (!current || current.end - current.start < 1) return;
    const splitAfter = Math.floor((current.start + current.end) / 2);
    const second: SplitRange = {
      start: splitAfter + 1,
      end: current.end,
      confidence: 0.5,
      templateId: current.templateId,
      templateKey: current.templateKey,
    };
    current.end = splitAfter;
    current.confidence = 0.5;
    current.boundaryReason = "template_change";
    ranges.splice(index + 1, 0, second);
    updateProposalRanges(ranges);
  }

  function assignProposalTemplate(index: number, templateId: string) {
    if (!splitProposal) return;
    const ranges = splitProposal.ranges.map((range) => ({ ...range }));
    const range = ranges[index];
    if (!range) return;
    if (templateId) {
      const template = templateOptions.find((option) => option.id === templateId);
      range.templateId = templateId;
      range.templateKey = template?.key;
    } else {
      delete range.templateId;
      delete range.templateKey;
    }
    updateProposalRanges(ranges);
  }

  async function splitDocument(approval: "all" | "high-confidence") {
    if (!splitTarget) return;
    setSplitError("");
    let ranges: SplitRange[] = [];
    for (const part of splitRangeText.split(",")) {
      const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(part);
      if (!match) {
        setSplitError("Enter page ranges such as 1-2, 3-4.");
        return;
      }
      ranges.push({ start: Number(match[1]), end: Number(match[2]) });
    }
    if (splitProposal) {
      ranges = ranges.map((range, index) => {
        const proposal = splitProposal.ranges[index];
        return proposal?.start === range.start && proposal.end === range.end
          ? { ...range, ...proposal }
          : range;
      });
    }
    if (approval === "high-confidence") {
      const reviewed: SplitRange[] = [];
      for (const range of ranges) {
        const previous = reviewed.at(-1);
        if (previous && previous.boundaryReason && (previous.confidence ?? 0) < 0.9) {
          previous.end = range.end;
          previous.confidence = Math.min(previous.confidence ?? 0, range.confidence ?? 0);
          previous.boundaryReason = range.boundaryReason;
          if (previous.templateId !== range.templateId) {
            delete previous.templateId;
            delete previous.templateKey;
          }
        } else {
          reviewed.push({ ...range });
        }
      }
      ranges = reviewed;
    }
    if (ranges.length < 2) {
      setSplitError("At least one boundary must remain after reviewing confidence.");
      return;
    }

    setSplitting(true);
    try {
      const response = await fetch(`/api/documents/${splitTarget.id}/split`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ranges: ranges.map(({ start, end, templateId, confidence, boundaryReason }) => ({
            start,
            end,
            ...(templateId ? { templateId } : {}),
            ...(confidence !== undefined ? { confidence } : {}),
            ...(boundaryReason ? { boundaryReason } : {}),
          })),
        }),
      });
      const result = await response.json() as {
        children?: Array<{
          id: string;
          name: string;
          metadata?: { templateId?: string };
        }>;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error ?? "Unable to split PDF.");
      const children = result.children ?? [];
      let failedClassifications = 0;
      for (const child of children) {
        if (child.metadata?.templateId || autoDetect) {
          try {
            let templateId = child.metadata?.templateId;
            if (!templateId && autoDetect) {
              const classificationResponse = await fetch("/api/documents/classify", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ documentId: child.id }),
              });
              const classification = await classificationResponse.json() as ClassificationResponse;
              if (!classificationResponse.ok) throw new Error(classification.error ?? "Classification failed.");
              if (classification.status !== "classified" || !classification.selected) continue;
              templateId = classification.selected.templateId;
            }
            if (!templateId) continue;
            const extractionResponse = await fetch("/api/extractions", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                documentId: child.id,
                templateId,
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
        <div className="app-heading-actions">
          <button type="button" className="filter-reset" disabled={uploading || bulkUploading} onClick={() => bulkInputRef.current?.click()}>
            <FileUp size={16} /> Upload ZIP
          </button>
          <button type="button" className="app-primary" disabled={uploading || bulkUploading} onClick={() => inputRef.current?.click()}>
            <Upload size={17} /> Upload document
          </button>
        </div>
      </div>
      <input
        ref={bulkInputRef}
        className="upload-input"
        type="file"
        accept=".zip,application/zip"
        disabled={uploading || bulkUploading}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void uploadBulkArchive(file);
        }}
      />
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
      {bulkError && <p className="upload-error" role="alert">{bulkError}</p>}
      {bulkUploading && (
        <section className="upload-queue" aria-label="ZIP upload progress">
          <article>
            <div><strong>{bulkArchive?.name ?? "ZIP archive"}</strong><span>Uploading archive</span></div>
            <progress max={100} value={bulkProgress} aria-label="ZIP upload progress" />
          </article>
        </section>
      )}
      {bulkResults?.files && (
        <section className="bulk-upload-results" aria-label="ZIP upload results">
          <h2>Archive results</h2>
          <p>
            {bulkResults.totals?.uploaded ?? 0} uploaded · {bulkResults.totals?.duplicates ?? 0} duplicates
            · {bulkResults.totals?.failed ?? 0} failed
          </p>
          <ul>
            {bulkResults.files.map((result) => (
              <li key={result.name}>
                <span><strong>{result.name}</strong> · {result.status}{result.error ? ` · ${result.error}` : ""}</span>
                {result.status === "failed" && bulkArchive && (
                  <button
                    type="button"
                    className="filter-reset"
                    disabled={bulkUploading}
                    onClick={() => void uploadBulkArchive(bulkArchive, result.name)}
                  >
                    Retry
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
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
              onChange={(event) => {
                setSplitProposal(null);
                setSplitRangeText(event.currentTarget.value);
              }}
              placeholder="1-2, 3-4"
              disabled={splitting}
            />
          </label>
          <button
            type="button"
            className="filter-reset"
            disabled={proposingBoundaries || splitting || splitPages.length < 2}
            onClick={() => void proposeBoundaries()}
          >
            {proposingBoundaries ? "Classifying pages…" : "Propose boundaries"}
          </button>
          {splitProposal && (
            <section aria-label="Page classifications and proposed ranges" className="pdf-split-proposal">
              <p role="status">
                {splitProposal.providerAvailable
                  ? "Page classification used headings and the configured provider for ambiguous pages."
                  : "Signal-only classification: configure the provider to classify ambiguous pages."}
              </p>
              {splitProposal.ranges.map((range, index) => (
                <div className="pdf-proposed-range" key={`${range.start}-${range.end}`}>
                  <strong>Child {index + 1}: pages {range.start}–{range.end}</strong>
                  {range.boundaryReason && (
                    <span>Boundary confidence {Math.round((range.confidence ?? 0) * 100)}%</span>
                  )}
                  <label>
                    Template for this child
                    <select
                      aria-label={`Template for child ${index + 1}`}
                      value={range.templateId ?? ""}
                      onChange={(event) => assignProposalTemplate(index, event.currentTarget.value)}
                    >
                      <option value="">Detect after splitting</option>
                      {templateOptions.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.key} · v{template.version}
                        </option>
                      ))}
                    </select>
                  </label>
                  {index < splitProposal.ranges.length - 1 && (
                    <div className="pdf-boundary-actions">
                      <button type="button" className="filter-reset" onClick={() => mergeProposalRange(index)}>
                        Merge with next
                      </button>
                      {range.end > range.start && (
                        <button type="button" className="filter-reset" onClick={() => splitProposalRange(index)}>
                          Split this range
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
          <ol className="pdf-split-pages">
            {splitPages.map(({ page, text }) => {
              const rangeIndex = splitProposal?.ranges.findIndex((range) => range.end === page);
              const boundaryRange = rangeIndex !== undefined && rangeIndex >= 0
                ? splitProposal?.ranges[rangeIndex]
                : undefined;
              const nextRange = rangeIndex !== undefined && rangeIndex >= 0
                ? splitProposal?.ranges[rangeIndex + 1]
                : undefined;
              const pageClassification = splitProposal?.pages[page - 1];
              return (
                <li className="pdf-page-thumbnail" key={page}>
                  <strong>Page {page}</strong>
                  {pageClassification && (
                    <small>
                      {pageClassification.kind}
                      {pageClassification.templateKey ? ` · ${pageClassification.templateKey}` : ""}
                      {` · ${Math.round(pageClassification.confidence * 100)}%`}
                    </small>
                  )}
                  <span>{text}</span>
                  {rangeIndex !== undefined && boundaryRange && nextRange && (
                    <label className="pdf-boundary-marker">
                      Break after page {page}
                      <input
                        type="range"
                        aria-label={`Boundary after page ${page}`}
                        min={boundaryRange.start}
                        max={nextRange.end - 1}
                        value={page}
                        onChange={(event) => adjustProposalBoundary(rangeIndex, Number(event.currentTarget.value))}
                      />
                    </label>
                  )}
                </li>
              );
            })}
          </ol>
          {splitError && <p className="upload-error" role="alert">{splitError}</p>}
          <div className="pdf-split-approvals">
            <button type="button" className="app-primary" disabled={splitting || splitPages.length < 2} onClick={() => void splitDocument("all")}>
              {splitting ? "Splitting…" : "Approve all & split"}
            </button>
            <button
              type="button"
              className="filter-reset"
              disabled={splitting || proposingBoundaries || !splitProposal}
              onClick={() => void splitDocument("high-confidence")}
            >
              Approve high-confidence only
            </button>
          </div>
        </section>
      )}
    </main>
  );
}
