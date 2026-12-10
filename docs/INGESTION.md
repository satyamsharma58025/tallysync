# Document ingestion

## Uploads

Signed-in workspace members upload files through the Documents page. The upload flow checks the file type and size, computes SHA-256 in the browser, stores the file under a tenant-prefixed object key, and creates the document record after storage verification. Duplicate files are detected per tenant by SHA-256.

The document list polls for updated statuses. The optional automatic-detection control classifies a newly uploaded document and queues extraction when a template is selected confidently.

## PDF classification and splitting

For a multi-document PDF, a workspace owner, admin, or uploader can choose **Split PDF** on an unsplit PDF document. `GET /api/documents/{id}/split` returns the page count and a bounded text preview for each page. **Propose boundaries** classifies page headings and separator signals locally, uses the configured extraction provider for ambiguous pages when available, and groups the page labels into proposed ranges. Ambiguous pages without a provider remain unclassified; they are not assigned a template by default. Per-page provider results are cached by tenant and page hash.

Reviewers can adjust proposed boundaries with the page sliders, choose a template per child, and approve all ranges or merge low-confidence boundaries before approval. The split endpoint accepts ordered ranges, for example:

```json
{
  "ranges": [
    { "start": 1, "end": 2 },
    { "start": 3, "end": 4 }
  ]
}
```

Ranges must cover every page exactly once, be contiguous and ordered, and contain at least two child documents. The endpoint creates tenant-scoped child PDFs and records the parent document and inclusive page boundaries. The original remains unchanged. When automatic detection is selected, confidently matched children are queued for extraction. Changes to proposed ranges are included in the split audit event.

Current limits: splitting accepts PDFs of up to 100 pages. Page signals use extracted text, so image-only pages depend on the configured OCR/provider path. The current boundary proposal is heuristic and does not have a dedicated mixed-document boundary evaluation set yet; review the ranges before approval.

## Not yet available

Inbound email, Google Drive/OneDrive folder watches, public API keys and OpenAPI docs, and ZIP/bulk ingestion are not implemented. Do not treat the signed-in upload endpoint as a public REST API.
