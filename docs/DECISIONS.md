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
