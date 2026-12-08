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

MailHog captures magic-link and workspace invitation emails at `http://localhost:8025`. Configure Google and Microsoft OAuth credentials in `.env` to enable those providers.

## Validation

```bash
npm run lint
npm run typecheck
npm run build
```

## Service ports

- Application: 3000
- PostgreSQL: 5432
- Redis: 6379
- MinIO API: 9000
- MinIO console: 9001
- MailHog SMTP: 1025
- MailHog UI: 8025
