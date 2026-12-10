import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { classifyPagesAndProposeRanges } from "../src/documents/page-classifier";
import { preprocessDocument } from "../src/extraction/preprocess";

const templates = [
  { id: "invoice-id", key: "invoice", version: 1, title: "Supplier invoice" },
  { id: "receipt-id", key: "receipt", version: 1, title: "Receipt" },
  { id: "table-id", key: "generic-table", version: 1, title: "Generic table" },
];

const cases = [
  { pages: ["Supplier invoice\nInvoice 1\nPage 1 of 2", "Invoice lines\nPage 2 of 2", "Receipt\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Supplier invoice\nPage 1 of 1", "", "Receipt\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Receipt\nPage 1 of 1", "Supplier invoice\nPage 1 of 1"], boundaries: [1] },
  { pages: ["Generic table\nPage 1 of 2", "Table continues\nPage 2 of 2", "Supplier invoice\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Supplier invoice\nPage 1 of 1", "END OF DOCUMENT", "Generic table\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Supplier invoice\nPage 1 of 2", "Line items continue\nPage 2 of 2", "Receipt\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Supplier invoice\nPage 3 of 3", "Supplier invoice\nPage 1 of 1"], boundaries: [1] },
  { pages: ["", "Receipt\nPage 1 of 1", "Generic table\nPage 1 of 1"], boundaries: [2] },
  { pages: ["Supplier invoice\nPage 1 of 1", "Receipt\nPage 1 of 1", "Generic table\nPage 1 of 1"], boundaries: [1, 2] },
  { pages: ["Supplier invoice\nPage 1 of 1", "Receipt\nPage 1 of 1", "END OF DOCUMENT", "Generic table\nPage 1 of 1"], boundaries: [1, 3] },
];

async function createPdf(pageTexts: string[]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pageTexts) {
    const page = pdf.addPage();
    text.split("\n").forEach((line, index) => {
      if (line) page.drawText(line, { x: 40, y: 740 - index * 24, font, size: 12 });
    });
  }
  return new Uint8Array(await pdf.save());
}

describe("synthetic mixed-document PDF evaluation", () => {
  it("meets classification and boundary precision/recall thresholds across ten bundles", async () => {
    let correctPages = 0;
    let totalPages = 0;
    let trueBoundaries = 0;
    let falseBoundaries = 0;
    let missedBoundaries = 0;

    for (const [caseIndex, fixture] of cases.entries()) {
      const bytes = await createPdf(fixture.pages);
      const prepared = await preprocessDocument({ bytes, contentType: "application/pdf" });
      const pageTexts = Array.from({ length: prepared.pageCount }, (_, index) =>
        prepared.layout.filter((item) => item.page === index + 1).map((item) => item.text).join(" "),
      );
      const result = await classifyPagesAndProposeRanges(pageTexts, templates, async () => ({
        status: "needs_template",
        suggestions: [],
      }));
      const expectedLabels = fixture.pages.map((text) => {
        const firstLine = text.split("\n")[0]?.toLowerCase();
        if (!text.trim()) return "blank";
        if (firstLine === "end of document") return "separator";
        if (firstLine === "supplier invoice") return "invoice";
        if (firstLine === "receipt") return "receipt";
        if (firstLine === "generic table") return "generic-table";
        return "continuation";
      });

      totalPages += expectedLabels.length;
      correctPages += result.pages.filter((label, index) => {
        const actual = label.kind === "template" ? label.templateKey : label.kind;
        return actual === expectedLabels[index];
      }).length;

      const expected = new Set(fixture.boundaries.map((page) => `${caseIndex}:${page}`));
      const actual = new Set(result.ranges.slice(0, -1).map((range) => `${caseIndex}:${range.end}`));
      trueBoundaries += [...actual].filter((boundary) => expected.has(boundary)).length;
      falseBoundaries += [...actual].filter((boundary) => !expected.has(boundary)).length;
      missedBoundaries += [...expected].filter((boundary) => !actual.has(boundary)).length;
    }

    const classificationAccuracy = correctPages / totalPages;
    const boundaryPrecision = trueBoundaries / (trueBoundaries + falseBoundaries);
    const boundaryRecall = trueBoundaries / (trueBoundaries + missedBoundaries);
    expect(classificationAccuracy).toBeGreaterThanOrEqual(0.95);
    expect(boundaryPrecision).toBeGreaterThanOrEqual(0.95);
    expect(boundaryRecall).toBeGreaterThanOrEqual(0.95);
  });
});
