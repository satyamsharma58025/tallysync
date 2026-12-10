import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  PdfSplitError,
  splitPdfByPageRanges,
  type PdfPageRange,
} from "../src/documents/pdf-split";

const invalidRanges: PdfPageRange[][] = [
  [{ start: 2, end: 2 }],
  [{ start: 1, end: 3 }, { start: 3, end: 4 }],
  [{ start: 1, end: 2 }, { start: 4, end: 4 }],
  [{ start: 1, end: 5 }],
];
const invalidRangeCases: Array<[PdfPageRange[]]> = invalidRanges.map((ranges) => [ranges]);

async function makePdf(pageCount: number) {
  const document = await PDFDocument.create();
  for (let page = 0; page < pageCount; page += 1) document.addPage();
  return document.save();
}

describe("PDF page splitting", () => {
  it("creates child PDFs for ordered contiguous ranges covering the source", async () => {
    const bytes = await makePdf(4);
    const result = await splitPdfByPageRanges(bytes, [
      { start: 1, end: 2 },
      { start: 3, end: 4 },
    ]);

    expect(result.pageCount).toBe(4);
    expect(await Promise.all(result.documents.map(async (child) =>
      (await PDFDocument.load(child)).getPageCount(),
    ))).toEqual([2, 2]);
  });

  it.each(invalidRangeCases)("rejects incomplete or overlapping page ranges", async (ranges) => {
    await expect(splitPdfByPageRanges(await makePdf(4), ranges))
      .rejects.toBeInstanceOf(PdfSplitError);
  });

  it("rejects non-PDF bytes with a clear error", async () => {
    await expect(splitPdfByPageRanges(new TextEncoder().encode("not a pdf"), [
      { start: 1, end: 1 },
    ])).rejects.toThrow("not a readable PDF");
  });
});
