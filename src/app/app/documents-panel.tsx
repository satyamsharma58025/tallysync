"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, FileUp, LoaderCircle, Upload } from "lucide-react";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";
import { sha256File } from "@/storage/file-hash";

type DocumentRow = {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  approvedRunId: string | null;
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

let uploadSequence = 0;

function displayDate(value: string) {
  return new Date(value).toLocaleString();
}

export function DocumentsPanel({ title }: { title: string }) {
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const refreshDocuments = useCallback(async () => {
    const response = await fetch("/api/documents");
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? "Unable to load documents.");
    setDocuments(body.documents);
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/documents")
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "Unable to load documents.");
        if (active) setDocuments(body.documents);
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : "Unable to load documents.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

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
      await refreshDocuments();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to refresh documents.");
    } finally {
      setUploading(false);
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
        {!loading && documents.length === 0
          ? <div className="app-empty"><span className="empty-icon"><Upload size={26} /></span><h2>No documents yet</h2><p>Upload a PDF, image or spreadsheet to begin.</p></div>
          : <ul>{documents.map((document) => (
            <li key={document.id}>
              <div><strong>{document.name}</strong><span>{displayDate(document.createdAt)}</span></div>
              <span className="document-status">{document.status}</span>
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
      </section>
    </main>
  );
}
