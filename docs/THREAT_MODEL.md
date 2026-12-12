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

## Public API and ingestion controls

- Public API credentials are high-entropy bearer tokens. Only SHA-256 hashes and display prefixes are stored; creation/rotation returns the cleartext exactly once.
- Key lookup sets a transaction-local hash context and can select only the matching key. Normal reads and writes are tenant-scoped and protected by FORCE RLS. API scopes are checked server-side, with a Redis rate limit.
- Never include API keys in query parameters or logs. The documentation console does not persist keys, clears its input after sending, and is same-origin.
- API uploads enforce a byte-derived MIME allow-list, a 25 MB limit, SHA-256 duplicate detection and configured antivirus scanning.
- ZIP ingestion rejects traversal paths, symlinks/special files, nested archives, excessive entries, expansion size and compression ratio. Each extracted entry has its MIME signature checked and is scanned independently.
- Inbound email verifies a timestamped HMAC over webhook RFC822 bodies, bounds raw size and attachment count/size, requires exact sender allow-list matches, rejects automated/looped messages, sniffs MIME signatures, scans attachments, hashes for deduplication, and stores raw messages in a tenant-prefixed object key with a 30-day expiry worker. Replay of a valid message ID is deduplicated by a tenant-scoped unique constraint.
- IMAP passwords are encrypted with tenant data keys, omitted from settings responses and logs, and re-encrypted during tenant key rotation. IMAP connections require TLS, resolve the configured hostname to public addresses only, connect to the vetted IP while verifying the original hostname, cap literal/response sizes, process unseen messages through the same webhook checks, and mark messages seen only after successful or deterministic handling. Use a least-privilege mailbox account and rotate credentials if exposed.
- Webhook signing secrets remain in environment/secret storage, not tenant records. Do not log mail credentials, raw messages, message bodies, or cleartext webhook secrets.
- Drive and OneDrive folder watches are not implemented. When added, OAuth must use least-privilege read-only file scopes, tenant-bound encrypted refresh tokens, explicit folder selection, revocation/disconnect, and scope review; do not reuse broad sign-in tokens.
- API rate limits use Redis counters keyed by API-key ID and fixed minute window; request IP headers do not define the limit and cannot bypass it. Redis unavailability fails closed. Creating a replacement key creates a new limit bucket, so key creation is capped to 20 active keys per workspace and must be audited.
- API-key display prefixes are non-secret. Full key strings must never be logged or included in responses after create/rotate. Keep API keys out of browser storage and URLs; the same-origin docs console clears its input after sending.
- ZIP extraction bounds compressed and expanded bytes, expansion ratio, entry count and nesting, rejects encrypted/symlink/special entries and traversal paths, and validates each supported file independently. Never recursively unpack user-controlled nested archives.

## Dependency audit status

The current full audit reports eight moderate transitive findings: `esbuild` through the installed Drizzle Kit loader and `minimatch` through `archiver-node`/`write-excel-file`. `npm audit fix --legacy-peer-deps` applies compatible fixes but leaves these findings; the suggested forced resolutions downgrade Drizzle Kit and `write-excel-file` across breaking versions. Keep these advisories documented and re-evaluate when compatible upstream releases are available. The high-severity audit gate passes.
