# DocFlow

Universal document-to-automation platform foundation.

## Quick start

```bash
docker compose up -d
npm install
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

Stage 2 adds the neutral product shell, marketing redesign, workspace UI, sign-in foundation, PostgreSQL/Drizzle schema, tenant isolation intent, local infrastructure and CI. Authentication providers, real storage and migration execution are intentionally deferred to subsequent stages.
