# Runbook

## Local infrastructure

```bash
docker compose up -d
npm install
npm run dev
```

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
