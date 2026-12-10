import { describe, expect, it, vi } from "vitest";
import { classifyPagesAndProposeRanges } from "../src/documents/page-classifier";

const templates = [
  { id: "invoice-id", key: "invoice", version: 1, title: "Supplier invoice" },
  { id: "receipt-id", key: "receipt", version: 2, title: "Receipt" },
];

describe("per-page classification and boundary proposals", () => {
  it("uses document headings and separator signals before invoking the model", async () => {
    const classify = vi.fn(async () => ({
      status: "needs_template" as const,
      suggestions: [],
    }));
    const result = await classifyPagesAndProposeRanges([
      "Supplier invoice\nInvoice number: A-1\nPage 1 of 2",
      "Line items continue\nPage 2 of 2",
      "END OF DOCUMENT",
      "Receipt\nMerchant: Example\nPage 1 of 1",
    ], templates, classify);

    expect(classify).toHaveBeenCalledTimes(1);
    expect(classify).toHaveBeenCalledWith(2);
    expect(result.pages.map(({ kind }) => kind)).toEqual([
      "template",
      "continuation",
      "separator",
      "template",
    ]);
    expect(result.ranges).toEqual([
      {
        start: 1,
        end: 3,
        templateId: "invoice-id",
        templateKey: "invoice",
        confidence: 0.98,
        boundaryReason: "separator",
      },
      {
        start: 4,
        end: 4,
        templateId: "receipt-id",
        templateKey: "receipt",
        confidence: 0.98,
      },
    ]);
  });

  it("uses the provider only for ambiguous pages and splits on template and page-number resets", async () => {
    const classify = vi.fn(async (page: number) => page === 2
      ? {
        status: "classified" as const,
        selected: {
          templateId: "invoice-id",
          templateKey: "invoice",
          version: 1,
          confidence: 0.87,
        },
        suggestions: [],
      }
      : { status: "needs_template" as const, suggestions: [] });
    const result = await classifyPagesAndProposeRanges([
      "Supplier invoice\nPage 1 of 2",
      "Details continue\nPage 2 of 2",
      "Receipt\nPage 1 of 1",
    ], templates, classify);

    expect(classify).toHaveBeenCalledTimes(1);
    expect(result.ranges).toEqual([
      {
        start: 1,
        end: 2,
        templateId: "invoice-id",
        templateKey: "invoice",
        confidence: 0.87,
        boundaryReason: "template_change",
      },
      {
        start: 3,
        end: 3,
        templateId: "receipt-id",
        templateKey: "receipt",
        confidence: 0.98,
      },
    ]);
  });

  it("marks empty pages as blank and rejects empty PDF page lists", async () => {
    const result = await classifyPagesAndProposeRanges([""], templates, async () => ({
      status: "needs_template",
      suggestions: [],
    }));
    expect(result.pages[0]).toMatchObject({ kind: "blank", confidence: 1 });
    await expect(classifyPagesAndProposeRanges([], templates, async () => ({
      status: "needs_template",
      suggestions: [],
    }))).rejects.toThrow("At least one page");
  });
});
