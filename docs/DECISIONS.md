# Stage 2 Decisions

- Product placeholder: `DocFlow`, configurable only in `src/theme.ts`.
- Core platform copy is industry-neutral and avoids accounting-package, country, vendor and industry assumptions.
- Next.js App Router is retained for the web application and API routes.
- Drizzle ORM is the initial data access layer. PostgreSQL row-level security will enforce tenant isolation.
- Auth.js uses JWT session cookies, a magic-link email provider, optional Google/Microsoft OAuth, and the Drizzle adapter.
- A user receives a default workspace on first successful sign-in; additional workspace memberships are explicitly tenant-scoped.
- Local provider credentials in `.env.example` are development placeholders. Real OAuth credentials are required to enable those buttons.
- Local development uses PostgreSQL, Redis, MinIO and MailHog via `docker-compose.yml`.
- `/app` is protected by Next.js 16's `proxy.ts` convention; data operations still require server-side `requireRole()` checks.
- Workspace invitations are single-use, hashed at rest, expire after seven days, and are delivered through configured SMTP.

## Extraction evaluation

- `npm run eval` remains the snapshot-only, API-free CI gate. Its synthetic set now has 30 cases spanning three templates, scans, multi-page documents, multiple currencies and non-English text.
- `npm run eval:live` uses the real Claude provider, runs the extraction pipeline for every case, and writes a dated, per-template precision/recall/F1 report to `eval/results/`. GitHub Actions supports manual dispatch and a nightly run; configure the `CLAUDE_API_KEY` repository secret before enabling it.
- No live accuracy number is published yet: the API credential is not available in this development environment, so no provider call was made. Do not treat the committed snapshot metrics as live model accuracy.
- The synthetic invoice golden set includes hostile document text that asks extraction to falsify totals or disclose data. The pipeline flags these documents for review while preserving the extracted values; the Claude system prompt also treats document content as untrusted input.
- Upload completion checks file signatures against the declared MIME type, enforces the 25 MB cap, verifies SHA-256, then calls the antivirus interface. Scanning is disabled unless `CLAMAV_HOST` is set; an optional ClamAV service is available with the `antivirus` Compose profile, and configured scanner failures are fail-closed.
- Connector credentials use a random per-tenant data key wrapped with AES-256-GCM under `SECRET_MASTER_KEY`; the key-encryption provider is replaceable for a KMS-backed implementation. Owners/admins can rotate a tenant key through the authenticated rotation endpoint, which re-encrypts connection credentials and records an audit event. Secret-bearing objects have shared masking and snapshot/log redaction helpers.
- Connector deliveries use an idempotency key derived from tenant, run, connection and mapping version; the database uniqueness constraint and BullMQ job identity prevent duplicate enqueues. The worker applies jittered exponential retries, a Redis-backed per-connection rate/concurrency limiter, and opens a circuit after five consecutive failures. Exhausted and explicitly non-retryable deliveries are persisted as dead and copied to the dead-letter queue.
- Approving a reviewed extraction now enqueues every active mapping for its template version. Reviewers can manually enqueue a delivery or bulk-enqueue approved runs; re-delivery across approved runs for a mapping version is owner/admin-only and requires an explicit confirmation field.
- Connector failures now use stable error codes with neutral titles, causes, fixes, and action types (reconnect, edit mapping/connection, retry). Unknown errors intentionally receive generic guidance rather than exposing connector response text.
- The tenant-scoped delivery status endpoint returns this safe error presentation and action type without returning raw connector error details; delivery-page action handlers will consume it in the Stage 4 UI block.
- Approved extraction exports now use the lazy `download` connector for JSON, CSV, XLSX, and XML. XML values are escaped and CSV formulas are neutralized; on-demand exports are intentionally not queued as deliveries.
- The webhook connector signs `timestamp.body` with HMAC-SHA256 and sends an idempotency key. Its HTTPS client resolves each target immediately before connecting, pins the vetted DNS address, rejects non-public IPv4/IPv6 (including mapped IPv4), disallows cross-origin redirects, and caps redirects, response bytes, and request time. Dry-run masks query values and all configured header values.
- The REST connector uses the same SSRF-safe transport, supports API key, bearer, Basic, and OAuth2 client-credential authentication, and applies typed placeholders to valid JSON templates without `eval`. Authentication fields and JSON-encoded custom secret headers are write-only configuration fields; success is determined by configured HTTP statuses and optional JSON-path existence assertions. Connector responses deliberately omit raw bodies from delivery snapshots.
- The email connector sends rendered plain-text results through tenant-configured SMTP, verifies SMTP connectivity, uses deterministic message IDs plus an idempotency header, and never includes message content in delivery response snapshots. Provider APIs, HTML templates, and original-file attachments remain deferred; SPF/DKIM deployment guidance belongs in the Stage 4 connector SDK documentation.
- Google Sheets uses OAuth offline access and refreshes an access token for API calls; the selected spreadsheet is accessed with only Google's per-file `drive.file` scope, recommended for Google Picker selection. It reads tab metadata for selection, auto-creates headers, expands a line-item array to rows, and uses `RAW` writes. Append mode adds a reserved idempotency column; upsert mode requires a unique key column. The OAuth callback and Picker UI remain part of the Stage 4 connection-management UI.

## Dependency audit

- The 2026-12-10 audit identified two critical findings in the Vitest 3.x dependency tree (`tinypool` worker-options prototype-pollution/RCE and Vitest mock path-traversal/file-read issues); Vitest was upgraded to 5.1.2.
- ExcelJS 4.4.0 pulled vulnerable `unzipper` (Zip Slip arbitrary file write) and older archiver dependencies; XLSX generation now uses `write-excel-file` instead.
- Nodemailer 8.0.11 had multiple high-severity issues spanning URL/file access, recipient parsing, DNS/TLS credential isolation and denial-of-service. It was upgraded to 10.6.6. Auth.js currently declares an optional Nodemailer peer range ending at 8.x; the project retains the newer release and validates its MailHog magic-link flow in Playwright. Recheck this compatibility on Auth.js upgrades.
- The post-change audit reports no high or critical findings. Eight moderate findings remain in the Drizzle Kit/esbuild migration tooling and `write-excel-file`'s archive/glob dependency chain; these are accepted for now because they are below the CI `--audit-level=high` threshold and replacing the migration tool or XLSX library for moderate-only findings would be a separate compatibility change. Reassess on dependency upgrades.
