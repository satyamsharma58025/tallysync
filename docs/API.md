# Public API

The public API is available at `/api/v1`. The interactive API page is at `/api/docs`, and its OpenAPI 3.1 document is served from `/api/docs/openapi.json`. The specification's request and response schemas are derived from shared Zod schemas.

## API keys

Workspace owners and admins create, list, rotate and revoke keys in **Settings**. A key is shown only at creation or rotation. The database stores a SHA-256 hash and a display prefix, never the cleartext key. Keys can have these scopes:

- `documents:write`: upload files.
- `documents:read`: list documents and read status.
- `results:read`: read extraction results.
- `deliveries:read`: read delivery attempt events.

Keys are tenant-scoped by FORCE ROW LEVEL SECURITY. The API applies a fixed-window limit of 60 requests per key per minute in Redis and records last-use time and the proxy-provided client IP. The docs try-it form does not persist the entered key in browser storage and clears the key field after a request.

Send credentials using `Authorization: Bearer ts_live_…`. Do not put keys in URLs, source code, browser storage, or logs. Revoke exposed keys immediately; rotation creates a replacement and revokes the old key atomically.

## Endpoints

### Upload

`POST /api/v1/documents` requires `documents:write` and accepts `multipart/form-data` with a `file` field. Maximum size is 25 MB. MIME type is detected from file bytes, then size, SHA-256 and configured antivirus checks run before tenant-prefixed object storage. Repeated content in the same workspace returns the existing document as `duplicate`.

To start processing as part of the upload, include `template` as an active template key or `auto`. The auto option classifies the document against enabled tenant and system templates; uncertain classifications remain in `needs_template` for review. Processing is queued and the response includes its job ID. `deliver` defaults to `false`; when set to `true`, only an extraction completed without validation issues is auto-approved and routed to configured mappings. Results that need review are not automatically delivered.

Optionally provide both `callbackUrl` and `callbackSecret` to receive signed processing-completion, failure, or `needs_template` events. Callback URLs must use HTTPS and resolve to public addresses; redirects are constrained by the existing outbound-request protections. The callback secret must contain at least 32 characters and is encrypted at rest. Callbacks are retried independently from extraction up to eight times with exponential backoff. Requests include `x-tallysync-timestamp`, `x-tallysync-signature: t=<unix-seconds>,v1=<HMAC-SHA256>`, and an idempotency key. Verify the signature over `<timestamp>.<raw JSON body>` and deduplicate by `eventId`.

Multipart uploads accept an `Idempotency-Key` header to safely replay a request. For direct-to-storage uploads, call `POST /api/v1/documents/upload-url` with file metadata. It returns a five-minute signed `PUT` URL, the document ID, and the exact headers required for the object upload. Send the bytes to that URL, then call `POST /api/v1/documents/{id}/complete` with the same metadata and optional processing fields (`template`, `deliver`, `callbackUrl`, `callbackSecret`). Completion validates the stored bytes, detected MIME type, size and SHA-256 before creating the document record and scheduling processing.

### Document list and status

- `GET /api/v1/documents?page=1&pageSize=25&status=uploaded` requires `documents:read`.
- `GET /api/v1/documents/{id}` requires `documents:read`. If processing was requested, its response includes the current stage (`queued`, `classifying`, `extracting`, `needs_review`, `delivering`, `delivery_queued`, `completed`, or `failed`) without exposing callback credentials.

### Results

`GET /api/v1/documents/{id}/results` requires `results:read` and returns the latest extraction run and its fields. It returns `404` until an extraction run exists.

### Delivery events

`GET /api/v1/deliveries?status=delivered` requires `deliveries:read` and returns up to 250 recent delivery attempt events.

`GET /api/v1/deliveries/events?status=delivered` requires `deliveries:read` and returns the corresponding attempt-event history.

### Inbound email webhook

`POST /api/email/inbound` is a provider webhook, not an API-key endpoint. Configure its secret and domain, create the workspace intake address in Settings, and allowlist exact sender addresses. Sign the raw RFC822 request using HMAC-SHA256 over `<unix-timestamp>.<raw-body>` and send `x-tallysync-timestamp` plus `x-tallysync-signature: sha256=<hex>`. The timestamp window is five minutes. Messages are bounded at 64 MB; attachments are bounded at 25 MB each, 50 MB total, and 10 files. Raw messages are retained in private tenant-prefixed object storage for 30 days, then deleted by the worker.

Owners and admins can instead select IMAP polling in Settings and provide a public IMAP hostname, username, password and mailbox. IMAP uses TLS on port 993 and polls unseen messages every two minutes. Credentials are encrypted at rest and are never returned by the settings API. The IMAP worker submits raw messages to the same signed processing path, so sender allow-lists, MIME/size checks, deduplication, loop protection and retention apply identically.

### Folder watches

Folder-watch management requires a signed-in workspace owner/admin session; it is not exposed to API keys. `POST /api/folder-watches/connect` starts Google Drive or OneDrive OAuth for a selected folder and optional template assignment. The OAuth callback stores the refresh token encrypted. `GET /api/folder-watches` lists watches, `GET /api/folder-watches/{id}` returns status, `PATCH /api/folder-watches/{id}` pauses or resumes polling, and `DELETE /api/folder-watches/{id}` disconnects and clears stored credentials. Active watches poll every two minutes; accepted files are hash-deduplicated, stored, and queued for processing. OAuth failures require reconnecting; other failures are recorded in audit events, not user-facing notifications.

## Response and security notes

Errors use a JSON `error` message. `401` means missing, invalid, expired or revoked credentials; `403` means insufficient scope; `429` means the per-key request limit was exceeded; `503` indicates a required service is unavailable. The try-it console sends a key only to the same-origin API and does not save it, but use it only in a trusted browser session.

API-key per-scope rate settings are not yet available.
