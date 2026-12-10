# Connector SDK

## Interface

A connector implements `src/connectors/types.ts`:

- `id`, `name`, `category`, and `authType`
- Zod `configSchema`
- Optional Zod `mappingTargetSchema`
- `test`, `dryRun`, and `deliver`

Return delivery failures with a stable status and whether they are retryable. The core worker owns idempotency keys, retries, redaction, and rate/concurrency limits.

## Adding a connector

1. Create `src/connectors/<connector-id>/index.ts`.
2. Define a strict Zod configuration schema. Mark secret fields with `.meta({ writeOnly: true })` or return write-only values from the connection API.
3. Add SSRF-safe HTTP behavior for network destinations. Reuse `safe-http.ts` and never accept private or metadata addresses.
4. Implement `test`, `dryRun`, and `deliver`. Dry runs must not send data.
5. Register the lazy loader in `src/connectors/index.ts`.
6. Add unit/mock-server tests under `tests/connectors/`.

## Worked example

The webhook connector demonstrates HMAC signing, timestamp replay protection, XML/JSON serialization, and a masked dry-run preview. It is registered in the lazy registry and has no special core routing.

Owners and admins can replace write-only credentials without reading the saved values using `POST /api/connections/{connectionId}/secrets/rotate` with `{ "secrets": { "<writeOnlyField>": "<replacement>" } }`. Only fields marked `writeOnly` in the connector schema are accepted. Values stay encrypted at rest; the audit event records field names only.
