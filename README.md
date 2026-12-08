# DocFlow

Universal document-to-automation platform foundation.

## Quick start

```bash
cp .env.example .env
docker compose up -d
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Open `http://localhost:3000` for the marketing page and `/app` for the workspace shell.
The workspace navigation includes empty-state pages for documents, review, templates, workflows, integrations, analytics, audit and settings.

## Validation

```bash
npm run lint
npm run typecheck
npm run build
```

## Stage 2 status

Auth.js provides magic-link email and optional Google/Microsoft sign-in. First sign-in creates a default workspace; additional members are stored in tenant-scoped memberships. Set OAuth credentials to enable those buttons. Local Docker credentials in `.env.example` are development-only placeholders; set unique secrets in production.

The application uses `docflow_login`, which inherits the non-superuser `docflow_app` role. Run migrations using `DATABASE_ADMIN_URL`. Tenant-owned queries use `withTenant(tenantId, callback)` to establish transaction-local RLS context.
