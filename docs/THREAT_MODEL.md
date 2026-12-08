# Threat Model

## Assets

- Tenant documents and extracted fields
- Authentication and invitation state
- Object-storage keys and signed URLs
- Destination credentials
- Audit events and extraction provenance

## Trust boundaries

- Browser and public API
- Next.js web application
- Worker and queue
- Database and object storage
- External AI providers
- User-configured connectors and webhooks

## Stage 2 controls

- Tenant identifiers must be present on every tenant-owned record.
- Signed storage URLs and short expiry are required for future document access.
- External input must be validated with Zod.
- Document text is untrusted and must not be executable instructions.
- Secrets must remain outside source control and the database in plaintext.
- Audit log entries must be append-only and immutable where legally required.
