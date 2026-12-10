# Document ingestion

## Uploads

Signed-in workspace members upload files through the Documents page. The upload flow checks the file type and size, computes SHA-256 in the browser, stores the file under a tenant-prefixed object key, and creates the document record after storage verification. Duplicate files are detected per tenant by SHA-256.

The document list polls for updated statuses. The optional automatic-detection control classifies a newly uploaded document and queues extraction when a template is selected confidently.

## Manual PDF splitting

For a multi-document PDF, a workspace owner, admin, or uploader can choose **Split PDF** on an unsplit PDF document. `GET /api/documents/{id}/split` returns the page count and a bounded text preview for each page. `POST` to the same route accepts ordered ranges, for example:

```json
{
  "ranges": [
    { "start": 1, "end": 2 },
    { "start": 3, "end": 4 }
  ]
}
```

Ranges must cover every page exactly once, be contiguous and ordered, and contain at least two child documents. The endpoint creates tenant-scoped child PDFs and records the parent document and inclusive page boundaries. The original remains unchanged. If automatic detection is enabled in the page, each child is classified and confidently matched children are queued for extraction.

Current limits: splitting accepts PDFs of up to 100 pages. Boundary assignment is manual; page text previews help the user decide ranges, but image-only pages require visual inspection. Automatic boundary detection, drag-to-adjust previews, and a mixed-document boundary evaluation set are not implemented yet.

## Not yet available

Inbound email, Google Drive/OneDrive folder watches, public API keys and OpenAPI docs, and ZIP/bulk ingestion are not implemented. Do not treat the signed-in upload endpoint as a public REST API.
