# Template authoring

System templates are versioned JSON assets under `templates/<key>/template.json`. The format is validated by `src/templates/template-format.ts`; its JSON Schema is published at `templates/template-format.schema.json`.

Each asset includes:

- `key`, semantic `version`, `title`, `description`, `functionGroup` and supported `languages`.
- The extraction `schema`, plain-language `fieldHints` and server-side `validationRules`.
- `suggestedConnectors` and optional `mappingPresets`.
- A synthetic `sampleFile` and matching `expectedOutput`.
- Live accuracy is not stored in the template asset. The gallery marks a template verified only when a dated live-provider report for the exact template version has field F1 of at least 0.90; otherwise it is beta.

To validate template assets and run the fast deterministic snapshot evaluation, use:

```sh
npm run templates:check
npm run eval
```

`npm run templates:migrate` converts the original `v1.json` assets to the current format. `npm run templates:write-schema` regenerates the JSON Schema after changing the format definition.

System templates are read-only in the gallery. Owners and admins can add an active workspace copy or create a private draft; copies are tenant-scoped and receive the next version number. The gallery supports search, function-group filtering and schema/sample preview. The current catalog has 25 templates, each with at least three synthetic evaluation documents.

The custom builder creates a private versioned draft. It supports bounded scalar and enum fields, nested groups, repeating tables, safe identifiers, required flags and field ordering. Nesting is capped at three levels and 100 total fields; repeating tables accept up to 1,000 rows. Owners and admins can request a Claude-generated schema proposal from a plain-language description; proposals can include nested groups and tables, are validated, and remain editable until saved. The builder validates a user-edited JSON sample and can test the schema on one to three sample documents; sample bytes are MIME-sniffed, size-limited, antivirus-scanned when configured, processed in memory, and not stored. Results show extracted values and field evidence coordinates. The user can correct each result and explicitly opt it into the template's tenant-isolated few-shot examples; up to three are selected by text overlap and supplied to extraction as untrusted context. Example source excerpts are capped at 4,000 characters, and the set is capped at three examples per template version. These AI features require `CLAUDE_API_KEY`. Automatic classification is available as an opt-in upload action; it evaluates active templates, presents up to three suggestions below the confidence threshold, and queues extraction when a template is selected confidently.

Owners and admins can export compatible workspace templates from the gallery as `tallysync.custom-template` JSON format version 1 and import that file into the current workspace. Import creates a new private draft version. The interchange format covers the custom builder's scalar, enum, nested-group, and repeating-table fields; other unsupported schema types cannot be exported through this format.

The gallery compares adjacent saved workspace versions and reports added, removed, renamed, type-changed, requiredness-changed fields and validation-rule changes, with a conservative breaking-change flag. Owners and admins can evaluate an available system-template upgrade against the matching synthetic cases; the UI reports before/after live F1 and affected mappings, and the server blocks an upgrade when F1 falls by more than 0.02. Mappings remain pinned to their recorded template ID and version. The system-template diff details are available after the upgrade in the workspace-version diff, rather than as a pre-upgrade review screen. Template upgrades require `CLAUDE_API_KEY`.

Live Claude evaluation requires `CLAUDE_API_KEY`; the owner can run it locally with `CLAUDE_API_KEY=... npm run eval:live`. No live accuracy is implied by snapshot metrics. Per-document and per-template token counts and estimated cost are recorded in the dated report; default pricing estimates can be overridden with `CLAUDE_INPUT_USD_PER_MILLION` and `CLAUDE_OUTPUT_USD_PER_MILLION`.

The workflow compares template F1 with `eval/live-baseline.json` and fails when an accepted template regresses by more than two points. After reviewing a live run, accept it intentionally with `npm run eval:accept-live -- YYYY-MM-DD`, then commit the updated baseline. New templates without an accepted baseline are reported as unbaselined until accepted.

Still deferred: workflow-level template version pinning and a dedicated folder-watch management UI. Google Drive/OneDrive folder polling and optional IMAP email polling are available; automatic PDF boundary proposals and review are documented in [INGESTION.md](./INGESTION.md).
