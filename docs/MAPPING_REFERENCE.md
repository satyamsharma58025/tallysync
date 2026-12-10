# Mapping Reference

Mapping rules connect extracted source paths to destination paths. Each save creates an immutable draft or revision; owners/admins activate one version for a connection and template version.

## Transforms

- `identity`, `constant`, `rename`
- `formatDate`, `numberFormat`, `round`
- `uppercase`, `lowercase`, `trim`
- `concat`, `split`, `regexExtract`, `lookup`
- `conditional`, `currencyConvert`
- `sumLineItems`, `countLineItems`
- `defaultIfEmpty`, `expression`

Transforms use Zod validation and a bounded interpreter. Arbitrary JavaScript and `eval` are not supported.

## Lookup tables

Lookup tables are tenant-owned. CSV imports replace the table atomically and accept `key,value` headers with at most 10,000 rows and 2 MB. Lookup transform `tableId` values must belong to the current tenant.

## Line items

Use `items[]` source paths for arrays. `sumLineItems` and `countLineItems` operate over line-item values. Destination arrays and objects are reconstructed safely from dotted paths.

## Preview and rollback

Live preview executes mappings against the last five approved runs without sending to a destination. Required destination fields and destination-schema mismatches are highlighted. Restore loads an older revision as a new draft; activation replaces the previous active revision.
