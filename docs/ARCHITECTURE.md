# Architecture

## Current foundation

- Next.js App Router for marketing, workspace and API routes
- React and TypeScript for the user interface
- Drizzle ORM for tenant, user and document schemas
- PostgreSQL for durable state with `tenant_id` row isolation
- Redis and BullMQ for future background jobs
- S3-compatible object storage for document originals
- A provider-neutral extraction and connector layer planned for later stages

## Core pipeline

`Ingest -> Classify -> Extract -> Validate -> Review -> Transform -> Deliver -> Audit`

The core pipeline is destination-neutral. Templates own extraction schemas and validation rules. Connectors implement authentication, mapping, dry-run and delivery.
