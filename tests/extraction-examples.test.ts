import { describe, expect, it } from "vitest";
import { selectRelevantExamples } from "../src/extraction/examples";

describe("custom extraction examples", () => {
  it("ranks relevant examples and caps the selected prompt examples", () => {
    const examples = [
      { sourceText: "Receipt shop tax total", expectedOutput: { kind: "receipt" } },
      { sourceText: "Invoice supplier invoice number total", expectedOutput: { kind: "invoice" } },
      { sourceText: "Invoice supplier invoice number due total", expectedOutput: { kind: "best-match" } },
      { sourceText: "Unrelated resume employment history", expectedOutput: { kind: "resume" } },
    ];
    const selected = selectRelevantExamples(examples, {
      content: [{ type: "text", text: "Supplier invoice number and total due." }],
      layout: [],
      pageCount: 1,
      ocrFallbackPages: [],
    });

    expect(selected).toHaveLength(3);
    expect(selected[0]?.expectedOutput).toEqual({ kind: "best-match" });
    expect(selected).not.toContain(examples[3]);
  });

  it("keeps candidate order when no document text can match", () => {
    const examples = [
      { sourceText: "First document", expectedOutput: 1 },
      { sourceText: "Second document", expectedOutput: 2 },
    ];
    expect(selectRelevantExamples(examples, {
      content: [],
      layout: [],
      pageCount: 1,
      ocrFallbackPages: [],
    })).toEqual(examples);
  });
});
