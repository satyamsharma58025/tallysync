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

## Connector controls

- Tenant data keys are wrapped by a master key and connector secrets are AES-GCM encrypted at rest.
- Secrets are write-only in client-facing schemas and redacted from logs and delivery snapshots.
- Credential replacement accepts only connector schema fields marked `writeOnly`; the endpoint never returns secret values and its audit payload contains field names only.
- Webhook signatures cover a timestamp and body; receivers must reject stale timestamps and verify HMAC-SHA256.
- Network connectors must re-resolve DNS, reject private/loopback/link-local/mapped-IPv4/IPv6 and metadata addresses, cap redirects, response size and timeout.
- Delivery idempotency keys combine tenant, run, connection and mapping version.
- Lookup, mapping, connection and delivery records are tenant-scoped and protected by FORCE RLS.
