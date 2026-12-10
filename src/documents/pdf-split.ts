import { PDFDocument } from "pdf-lib";

export interface PdfPageRange {
  start: number;
  end: number;
}

export class PdfSplitError extends Error {}

export async function splitPdfByPageRanges(
  bytes: Uint8Array,
  ranges: readonly PdfPageRange[],
): Promise<{ pageCount: number; documents: Uint8Array[] }> {
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(bytes);
  } catch {
    throw new PdfSplitError("The uploaded content is not a readable PDF.");
  }
  const pageCount = source.getPageCount();
  if (pageCount < 1 || pageCount > 100) {
    throw new PdfSplitError("PDF splitting supports between one and 100 pages.");
  }
  if (ranges.length < 2 || ranges.length > pageCount) {
    throw new PdfSplitError("Provide at least two ranges and no more than one range per page.");
  }

  let expectedStart = 1;
  for (const range of ranges) {
    if (!Number.isInteger(range.start) || !Number.isInteger(range.end)
      || range.start !== expectedStart || range.end < range.start || range.end > pageCount) {
      throw new PdfSplitError("Page ranges must be ordered, contiguous, non-overlapping, and cover the whole PDF.");
    }
    expectedStart = range.end + 1;
  }
  if (expectedStart !== pageCount + 1) {
    throw new PdfSplitError("Page ranges must cover every page in the PDF.");
  }

  const documents: Uint8Array[] = [];
  for (const range of ranges) {
    const child = await PDFDocument.create();
    const pageIndices = Array.from(
      { length: range.end - range.start + 1 },
      (_, index) => range.start - 1 + index,
    );
    const pages = await child.copyPages(source, pageIndices);
    pages.forEach((page) => child.addPage(page));
    documents.push(await child.save());
  }
  return { pageCount, documents };
}
