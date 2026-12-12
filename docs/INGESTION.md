# Document ingestion

## Uploads

Signed-in workspace members upload files through the Documents page. The upload flow checks the file type and size, computes SHA-256 in the browser, stores the file under a tenant-prefixed object key, and creates the document record after storage verification. Duplicate files are detected per tenant by SHA-256.

The document list polls for updated statuses. The optional automatic-detection control classifies a newly uploaded document and queues extraction when a template is selected confidently.

The public REST API accepts multipart uploads at `POST /api/v1/documents` with a `documents:write` API key. It checks content signatures, size, antivirus status (when configured), computes SHA-256, stores under the tenant prefix, and detects duplicates. Pass `template` (a key or `auto`) to queue classification/extraction; `deliver: true` requests automatic approval and configured delivery when validation succeeds. The response and `GET /api/v1/documents/{id}` expose the processing stage. Signed completion/failure callbacks can be configured per upload. Uploads without processing options remain stored without extraction. API keys can be created, listed, rotated and revoked in workspace Settings.

## PDF classification and splitting

For a multi-document PDF, a workspace owner, admin, or uploader can choose **Split PDF** on an unsplit PDF document. `GET /api/documents/{id}/split` returns the page count and a bounded text preview for each page. **Propose boundaries** classifies page headings and separator signals locally, uses the configured extraction provider for ambiguous pages when available, and groups the page labels into proposed ranges. Ambiguous pages without a provider remain unclassified; they are not assigned a template by default. Per-page provider results are cached by tenant and page hash.

Reviewers can adjust proposed boundaries with the page sliders, choose a template per child, and approve all ranges or merge low-confidence boundaries before approval. The split endpoint accepts ordered ranges, for example:

```json
{
  "ranges": [
    { "start": 1, "end": 2 },
    { "start": 3, "end": 4 }
  ]
}
```

Ranges must cover every page exactly once, be contiguous and ordered, and contain at least two child documents. The endpoint creates tenant-scoped child PDFs and records the parent document and inclusive page boundaries. The original remains unchanged. When automatic detection is selected, confidently matched children are queued for extraction. Changes to proposed ranges are included in the split audit event.

Current limits: splitting accepts PDFs of up to 100 pages. Page signals use extracted text, so image-only pages depend on the configured OCR/provider path. Synthetic mixed-document evaluations cover blank separators, out-of-order pages and multi-page documents; review proposed ranges before approval because real-world boundary accuracy has not been measured.

## Bulk ZIP uploads

Workspace users can upload ZIP archives from Documents. Archives are bounded by compressed size, entry count, per-file and total expanded size, and compression ratio. Path traversal, symlinks, special files, nested archives and unsupported or mismatched MIME types are rejected. Each entry is scanned and reported separately; failed entries can be retried from the result table. Archive entries are not recursively extracted.

## Inbound email

Owners and admins can create one workspace intake address in Settings after configuring `INBOUND_EMAIL_DOMAIN` and `INBOUND_EMAIL_WEBHOOK_SECRET`. Select either a signed webhook provider or optional IMAP polling. Webhook providers POST the raw RFC822 message to `/api/email/inbound`, with `x-tallysync-timestamp` (Unix seconds) and `x-tallysync-signature` (`sha256=<hex HMAC-SHA256>` over `<timestamp>.<raw body>`). Signatures expire after five minutes. The endpoint accepts messages up to 64 MB.

Configure exact sender addresses in the workspace allow-list before enabling ingestion. Messages from unlisted senders, automated messages, and detected reply loops are rejected. Up to 10 supported attachments are accepted, with a 25 MB per-file and 50 MB total attachment limit. File signatures, extension, size, SHA-256, duplicate status and configured antivirus are checked before tenant-prefixed storage. Nested archives and ZIP attachments are not accepted. The original signed message is stored in private object storage for 30 days; a daily worker removes expired raw objects and audit rows. Optional status replies require SMTP and carry loop-prevention headers.

IMAP uses TLS on port 993 and polls unseen messages every two minutes, processing at most 20 per inbox per poll. Credentials are encrypted with the tenant data key and re-encrypted during key rotation; they are never returned by Settings APIs or logged. The server requires the configured hostname to resolve exclusively to public IP addresses, connects to a resolved address with the hostname retained for TLS certificate verification, and rejects private, loopback, link-local, and reserved addresses. The poller uses the same bounded MIME parser, sender allow-list, loop protection, attachment checks, antivirus, deduplication, raw-message retention, and audit path as signed webhooks. Messages are marked seen after success or deterministic rejection; transient server errors remain unseen for retry. Configure the IMAP username/password with least-privilege mailbox access and TLS-capable app credentials.

## Google Drive and OneDrive

Owners and admins can begin OAuth setup with `POST /api/folder-watches/connect`, passing `provider` (`google_drive` or `onedrive`), the selected `folderId` and `folderName`, and optionally a template key/version. The response contains an authorization URL; the browser must complete it in the signed-in session and return to `/api/folder-watches/callback`. Google requests the `drive.file` scope; OneDrive requests delegated `Files.Read` plus `offline_access`. OAuth refresh tokens are encrypted with the tenant data key. Set the Google or Microsoft OAuth client credentials and register `${AUTH_URL}/api/folder-watches/callback` as a redirect URI.

Active folder watches are polled every two minutes. New files are downloaded over HTTPS from provider hosts, limited to 25 MB, MIME-sniffed, antivirus-scanned when configured, deduplicated by SHA-256, stored under the tenant prefix, and queued with the folder's template assignment. Provider cursors are encrypted with the OAuth refresh token and advance only after each changed file is ingested or a permanent rejection is recorded in the audit log. `GET /api/folder-watches` lists watches; `GET /api/folder-watches/{id}` reports status; `PATCH` pauses/resumes and `DELETE` disconnects and clears stored credentials. Revoked authorization moves a watch to `reauthorization_required`; polling failures are recorded in audit events. User-facing failure notifications are not implemented.

## Not yet available

Workflow-level template pins are not implemented. Folder-watch controls are API-only; a dedicated management UI and user-facing failure notifications remain outstanding.
