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
