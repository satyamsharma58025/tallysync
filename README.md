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

## Validation

```bash
npm run lint
npm run typecheck
npm run build
```

## Stage 2 status

Local Docker credentials in `.env.example` are development-only placeholders. Set unique secrets in production. The application uses the `docflow_login` principal, which inherits the non-superuser `docflow_app` role; migrations use the separate owner/admin URL.
