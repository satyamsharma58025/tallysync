import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConnectorError } from "../src/connectors/errors";
import { executeMappingRules } from "../src/connectors/mapping-transform";

const tableId = "30bfab06-77d4-45ee-a2ab-ec3028a35d7b";

describe("mapping transforms", () => {
  it("preserves nested source data when no rules are configured", () => {
    expect(executeMappingRules({
      "invoice.total": 42,
      "invoice.lines[0].price": 7,
      "invoice.lines[1].price": 35,
    }, [])).toEqual({
      invoice: {
        total: 42,
        lines: [{ price: 7 }, { price: 35 }],
      },
    });
  });

  it("maps nested destinations and handles identity, constants, and object renames", () => {
    expect(executeMappingRules({
      "person.full_name": "Ada Lovelace",
      "person.metadata": { source: "manual", active: true },
    }, [
      { sourcePath: "person.full_name", destinationPath: "contact.name" },
      {
        destinationPath: "contact.source",
        transform: { type: "constant", value: "imported" },
      },
      {
        sourcePath: "person.metadata",
        destinationPath: "contact.metadata",
        transform: { type: "rename", from: "source", to: "origin" },
      },
    ])).toEqual({
      contact: {
        name: "Ada Lovelace",
        source: "imported",
        metadata: { origin: "manual", active: true },
      },
    });
  });

  it("formats dates and numbers with deterministic output", () => {
    expect(executeMappingRules({ date: "2025-02-03T19:00:00Z", amount: 1234.567 }, [
      { sourcePath: "date", destinationPath: "date_iso", transform: { type: "formatDate", format: "iso-date" } },
      { sourcePath: "date", destinationPath: "date_us", transform: { type: "formatDate", format: "us-date" } },
      { sourcePath: "amount", destinationPath: "rounded", transform: { type: "round", decimals: 2 } },
      { sourcePath: "amount", destinationPath: "formatted", transform: { type: "numberFormat", decimals: 2, grouping: true } },
    ])).toEqual({
      date_iso: "2025-02-03",
      date_us: "02/03/2025",
      rounded: 1234.57,
      formatted: "1,234.57",
    });
  });

  it("normalizes strings and supports concatenate and split", () => {
    expect(executeMappingRules({ first: " Ada ", last: "LOVELACE", tags: "one,two,three" }, [
      { sourcePath: "first", destinationPath: "first_clean", transform: { type: "trim" } },
      { sourcePath: "first", destinationPath: "first_upper", transform: { type: "uppercase" } },
      { sourcePath: "last", destinationPath: "last_lower", transform: { type: "lowercase" } },
      {
        destinationPath: "full_name",
        transform: { type: "concat", sourcePaths: ["first", "last"], separator: "-" },
      },
      { sourcePath: "tags", destinationPath: "tag_list", transform: { type: "split", separator: "," } },
    ])).toEqual({
      first_clean: "Ada",
      first_upper: " ADA ",
      last_lower: "lovelace",
      full_name: " Ada -LOVELACE",
      tag_list: ["one", "two", "three"],
    });
  });

  it("extracts regex groups but rejects unsafe or missing matches", () => {
    expect(executeMappingRules({ reference: "Invoice INV-4021 approved" }, [
      {
        sourcePath: "reference",
        destinationPath: "invoice_id",
        transform: { type: "regexExtract", pattern: "INV-(\\d+)", group: 1 },
      },
    ])).toEqual({ invoice_id: "4021" });
    expect(() => executeMappingRules({ value: "aaaaaaaaaaaaaaaa" }, [{
      sourcePath: "value",
      destinationPath: "out",
      transform: { type: "regexExtract", pattern: "(a|aa)+$" },
    }])).toThrow("saved mapping rules are invalid");
    expect(() => executeMappingRules({ value: "nothing" }, [{
      sourcePath: "value",
      destinationPath: "out",
      transform: { type: "regexExtract", pattern: "wanted" },
    }])).toThrow("did not match");
  });

  it("looks up tenant-provided values and applies conditional branches", () => {
    expect(executeMappingRules({ vendor: "ACME", amount: 100 }, [
      {
        sourcePath: "vendor",
        destinationPath: "vendor_category",
        transform: { type: "lookup", tableId, defaultValue: "other" },
      },
      {
        sourcePath: "amount",
        destinationPath: "large",
        transform: {
          type: "conditional",
          operator: "gte",
          compareValue: 100,
          thenValue: true,
          elseValue: false,
        },
      },
    ], { [tableId]: { ACME: "supplies" } })).toEqual({
      vendor_category: "supplies",
      large: true,
    });
  });

  it("converts currencies with fixed and date-effective rates", () => {
    expect(executeMappingRules({ amount: 10, date: "2025-04-15" }, [
      {
        sourcePath: "amount",
        destinationPath: "fixed",
        transform: { type: "currencyConvert", rate: 1.5, decimals: 2 },
      },
      {
        sourcePath: "amount",
        destinationPath: "dated",
        transform: {
          type: "currencyConvert",
          datePath: "date",
          rates: [
            { effectiveDate: "2025-01-01", rate: 1.2 },
            { effectiveDate: "2025-04-01", rate: 1.4 },
          ],
        },
      },
    ])).toEqual({ fixed: 15, dated: 14 });
  });

  it("sums and counts line items and applies a missing-value default", () => {
    expect(executeMappingRules({
      "items[0].amount": 4,
      "items[1].amount": 6,
      "items[2].amount": 10,
    }, [
      { sourcePath: "items[]", destinationPath: "total", transform: { type: "sumLineItems", valuePath: "amount" } },
      { sourcePath: "items[]", destinationPath: "count", transform: { type: "countLineItems" } },
      {
        sourcePath: "notes",
        destinationPath: "notes",
        transform: { type: "defaultIfEmpty", value: "none" },
      },
    ])).toEqual({ total: 20, count: 3, notes: "none" });
  });

  it("evaluates the supported expression subset without evaluating JavaScript", () => {
    expect(executeMappingRules({ subtotal: 19.995, tax: 2 }, [
      {
        destinationPath: "total",
        transform: { type: "expression", expression: "round(fields.subtotal + tax, 2)" },
      },
      {
        destinationPath: "label",
        transform: { type: "expression", expression: '"TOTAL-" + upper("ok")' },
      },
    ])).toEqual({ total: 22, label: "TOTAL-OK" });
    expect(() => executeMappingRules({ value: 1 }, [{
      destinationPath: "out",
      transform: { type: "expression", expression: "process.exit()" },
    }])).toThrow(ConnectorError);
  });

  it("rejects unsafe output paths, type mismatches, and overlapping destinations", () => {
    expect(() => executeMappingRules({ value: 1 }, [{
      sourcePath: "value",
      destinationPath: "__proto__.polluted",
    }])).toThrow("saved mapping rules are invalid");
    expect(() => executeMappingRules({ value: "no" }, [{
      sourcePath: "value",
      destinationPath: "out",
      transform: { type: "round" },
    }])).toThrow("finite number");
    expect(() => executeMappingRules({ value: 1 }, [
      { sourcePath: "value", destinationPath: "a" },
      { sourcePath: "value", destinationPath: "a.b" },
    ])).toThrow(ConnectorError);
  });

  it("validates transformed output against the destination schema", () => {
    expect(() => executeMappingRules({ value: 42 }, [
      { sourcePath: "value", destinationPath: "label" },
    ], {}, z.object({ label: z.string() }))).toThrow("destination schema");
  });
});
