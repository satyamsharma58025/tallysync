import { describe, expect, it } from "vitest";
import { validateExtractionRules } from "../src/extraction/validation";

const now = new Date("2026-01-01T00:00:00.000Z");
const rules = [
  {
    type: "required",
    path: "vendor.name",
    severity: "error",
    message: "Vendor name is required.",
  },
  {
    type: "regex",
    path: "invoice_number",
    pattern: "^[A-Z]{3}-\\d+$",
    severity: "warning",
    message: "Invoice number format is unexpected.",
  },
  {
    type: "date_range",
    path: "invoice_date",
    min: "1900-01-01",
    max: "today",
    severity: "warning",
    message: "Invoice date is outside the expected range.",
  },
  {
    type: "sum",
    items_path: "line_items",
    quantity_path: "quantity",
    unit_price_path: "unit_price",
    total_path: "subtotal",
    tolerance: 0.02,
    severity: "warning",
    message: "Line items do not match the subtotal.",
  },
];

describe("data-driven extraction validation", () => {
  it("returns per-field errors and warnings from configured rule data", () => {
    const issues = validateExtractionRules({
      vendor: {},
      invoice_number: "INV / 12",
      invoice_date: "2035-01-01",
      line_items: [{ quantity: 2, unit_price: 5 }],
      subtotal: 12,
    }, rules, now);

    expect(issues).toEqual([
      { path: "vendor.name", severity: "error", message: "Vendor name is required." },
      { path: "invoice_number", severity: "warning", message: "Invoice number format is unexpected." },
      { path: "invoice_date", severity: "warning", message: "Invoice date is outside the expected range." },
      { path: "subtotal", severity: "warning", message: "Line items do not match the subtotal." },
    ]);
  });

  it("accepts valid totals within tolerance and explicit sum sources", () => {
    const issues = validateExtractionRules({
      invoice_date: "2025-12-31",
      subtotal: 10,
      tax: 0.8,
      total: 10.81,
      line_items: [{ quantity: 2, unit_price: 5 }],
    }, [
      ...rules.slice(1),
      {
        type: "sum",
        values: ["subtotal", "tax"],
        total_path: "total",
        tolerance: 0.02,
        severity: "warning",
        message: "Subtotal and tax do not match the total.",
      },
    ], now);

    expect(issues).toEqual([]);
  });

  it("surfaces invalid rule configuration instead of silently skipping it", () => {
    expect(() => validateExtractionRules({}, [{
      type: "regex",
      path: "code",
      pattern: "[",
      severity: "error",
      message: "Invalid expression.",
    }])).toThrow();
    expect(() => validateExtractionRules({}, [{ type: "unknown" }])).toThrow("Invalid template validation rule");
  });
});
