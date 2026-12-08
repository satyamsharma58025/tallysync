import { describe, expect, it } from "vitest";
import { restoreExtractedData } from "../src/extraction/field-values";

describe("restoreExtractedData", () => {
  it("rebuilds nested objects and indexed arrays from stored field paths", () => {
    expect(restoreExtractedData([
      { path: "vendor.name", value: "Example Supply" },
      { path: "line_items[0].description", value: "Paper" },
      { path: "line_items[0].quantity", value: 3 },
      { path: "line_items[1].description", value: "Ink" },
      { path: "total", value: 12.5 },
    ])).toEqual({
      vendor: { name: "Example Supply" },
      line_items: [
        { description: "Paper", quantity: 3 },
        { description: "Ink" },
      ],
      total: 12.5,
    });
  });

  it("rejects malformed, unsafe, conflicting and duplicate paths", () => {
    for (const path of ["vendor..name", "__proto__.polluted", "rows[10001].value"]) {
      expect(() => restoreExtractedData([{ path, value: true }])).toThrow();
    }

    expect(() => restoreExtractedData([
      { path: "vendor", value: null },
      { path: "vendor.name", value: "Example Supply" },
    ])).toThrow("Conflicting extracted-field paths");
    expect(() => restoreExtractedData([
      { path: "vendor.name", value: "First" },
      { path: "vendor.name", value: "Second" },
    ])).toThrow("Duplicate extracted-field path");
  });
});
