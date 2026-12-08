import { PDFDocument, StandardFonts } from "pdf-lib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { executeExtraction } from "../src/extraction/pipeline";
import { preprocessDocument } from "../src/extraction/preprocess";
import { MockProvider } from "../src/extraction/providers/mock";
import type { ExtractionTemplate, ProviderResult } from "../src/extraction/types";

const template: ExtractionTemplate = {
  id: "template-invoice",
  key: "invoice",
  version: 1,
  jsonSchema: {
    type: "object",
    properties: {
      invoice_date: { type: "string" },
      line_items: {
        type: "array",
        items: {
          type: "object",
          properties: {
            quantity: { type: "number" },
            unit_price: { type: "number" },
          },
          required: ["quantity", "unit_price"],
          additionalProperties: false,
        },
      },
      total: { type: "number" },
    },
    required: ["invoice_date", "line_items", "total"],
    additionalProperties: false,
  },
  rules: [],
};

function providerResult(data: unknown, evidence: ProviderResult["evidence"]): ProviderResult {
  return {
    data,
    evidence,
    usage: { inputTokens: 10, outputTokens: 5 },
  };
}

describe("document preprocessing", () => {
  it("splits scanned PDFs into pages for visual OCR fallback", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const bytes = await pdf.save();

    const result = await preprocessDocument({ bytes, contentType: "application/pdf" });

    expect(result.pageCount).toBe(2);
    expect(result.ocrFallbackPages).toEqual([1, 2]);
    expect(result.content.filter((block) => block.type === "document")).toHaveLength(2);
  });

  it("uses embedded text coordinates and converts TIFF images to PNG", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    page.drawText("Invoice 123", { x: 40, y: 700, font, size: 12 });
    const textPdf = await pdf.save();

    const textResult = await preprocessDocument({ bytes: textPdf, contentType: "application/pdf" });
    expect(textResult.ocrFallbackPages).toHaveLength(0);
    expect(textResult.layout[0]?.text).toBe("Invoice 123");
    expect(textResult.layout[0]?.bbox.every((coordinate) => coordinate >= 0 && coordinate <= 1)).toBe(true);

    const tiff = await sharp({
      create: {
        width: 10,
        height: 10,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    }).tiff().toBuffer();
    const imageResult = await preprocessDocument({ bytes: tiff, contentType: "image/tiff" });
    expect(imageResult.content[1]).toMatchObject({
      type: "image",
      source: { media_type: "image/png" },
    });
  });
});

describe("extraction pipeline", () => {
  it("classifies, extracts, self-checks, scores and grounds corrected fields", async () => {
    const initial = providerResult({
      invoice_date: "2026-03-20",
      line_items: [{ quantity: 2, unit_price: 3.5 }],
      total: 10,
    }, []);
    const checked = providerResult({
      invoice_date: "2026-03-20",
      line_items: [{ quantity: 2, unit_price: 3.5 }],
      total: 7,
    }, [{
      path: "total",
      page: 1,
      bbox: [0.7, 0.8, 0.9, 0.85],
      sourceText: "7.00",
      confidence: 0.94,
    }]);
    const provider = new MockProvider(initial, checked);

    const result = await executeExtraction(
      { bytes: Buffer.from("invoice data"), contentType: "text/csv" },
      template,
      provider,
    );

    expect(provider.calls).toEqual(["classify", "extract", "self-check"]);
    expect(result.data).toMatchObject({ total: 7 });
    expect(result.issues).toEqual([]);
    expect(result.inputTokens).toBe(20);
    expect(result.outputTokens).toBe(10);
    expect(result.fields.find((field) => field.path === "total")).toMatchObject({
      confidence: 0.94,
      page: 1,
      sourceText: "7.00",
    });
  });
});
