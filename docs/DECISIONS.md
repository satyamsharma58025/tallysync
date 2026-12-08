# Stage 2 Decisions

- Product placeholder: `DocFlow`, configurable only in `src/theme.ts`.
- Core platform copy is industry-neutral and avoids accounting-package, country, vendor and industry assumptions.
- Next.js App Router is retained for the web application and API routes.
- Drizzle ORM is the initial data access layer. PostgreSQL row-level security will enforce tenant isolation.
- Authentication providers and storage integrations are scaffolded as foundation work; provider credentials and infrastructure are deferred.
- Local development uses PostgreSQL, Redis, MinIO and MailHog via `docker-compose.yml`.
- The app shell is a static foundation route at `/app`; operational data will be added when backend auth and storage are implemented.
