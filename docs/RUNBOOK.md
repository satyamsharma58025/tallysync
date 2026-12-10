# Runbook

## Local infrastructure

```bash
cp .env.example .env
docker compose up -d
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

The local database migration uses the owner URL. Application requests use the separate `docflow_login` principal, which inherits the non-superuser `docflow_app` role. For PostgreSQL tenant tests:

```bash
DATABASE_URL=postgres://docflow_login:local-app-change-me@localhost:5432/docflow \
DATABASE_ADMIN_URL=postgres://docflow_admin:local-admin-change-me@localhost:5432/docflow \
npm test
```

The versioned, provider-neutral system templates live under `templates/`. `npm run db:seed` installs their schemas and validation rules as shared system templates; anonymized sample outputs are kept beside each versioned definition.

MailHog captures magic-link and workspace invitation emails at `http://localhost:8025`. Configure Google and Microsoft OAuth credentials in `.env` to enable those providers.

Uploads use the S3-compatible bucket configured by `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY` and `S3_SECRET_KEY`. The application creates the bucket when the configured storage credentials permit it. MinIO handles browser CORS for its endpoint by default; configure an equivalent bucket CORS policy for `AUTH_URL` with other S3 providers. Tenant IDs prefix every object key. Uploads are limited to 25 MB and the supported PDF, image, CSV and Excel MIME types; SHA-256 is verified against the stored object before a document row is created.
The configured S3 endpoint must also be reachable from the user's browser because upload bytes go directly to the presigned URL. For devices on a local network, set `S3_ENDPOINT` to the host's LAN address instead of `localhost`, and set `AUTH_URL` to the origin users open in their browser.

                                                                                                                                                                                                                                                The extraction queue uses Redis at `REDIS_URL`. Set `CLAUDE_API_KEY` (and optionally `CLAUDE_MODEL`) in `.env` before enqueueing an extraction. Start the API and worker in separate terminals with `npm run dev` and `npm run worker`. `GET /api/health` reports database, Redis, and object-storage readiness. The worker retries jobs with exponential backoff and records exhausted jobs in its dead-letter queue. When SMTP is configured, dead deliveries email tenant owners and admins; connection health failures also generate email alerts. PDF, JPEG, PNG, TIFF and CSV inputs are supported by the extraction pipeline.

                                                                                                                                                                                                                                                Reviewers, owners and admins can work the `/app/review` queue. The review page shows source evidence and confidence, and records field corrections and approve/reject decisions in the review history and audit log. `Ctrl+Enter` approves; `Ctrl+Shift+Enter` rejects.

                                                                                                                                                                                                                                                Approved extraction results can be downloaded as nested JSON, field-path/value CSV, or XLSX from the documents list or review page. Exports are tenant-scoped and are unavailable until a run is approved.

                                                                                                                                                                                                                                                The Inbox and Documents views fetch 25 rows per page and support status, template, and inclusive UTC date filters. While the browser tab is visible, document status chips refresh every five seconds.

## Validation

```bash
npm run lint
npm run typecheck
npm run build
npm test
npx playwright install chromium
npm run test:e2e
```

The Playwright smoke test uses the local Postgres app/admin URLs, MailHog SMTP/API and a browser-accessible MinIO endpoint from `.env`. It signs in by magic link, uploads a synthetic PDF, verifies duplicate detection, creates and exports/imports a custom template, then tests approval-triggered delivery, retry and dead-delivery email notification.

## Service ports

- Application: 3000
- PostgreSQL: 5432
- Redis: 6379
- MinIO API: 9000
- MinIO console: 9001
- MailHog SMTP: 1025
- MailHog UI: 8025
