import { describe, expect, it } from "vitest";
import { mappingRulesSchema, schemaFieldPaths } from "../src/connectors/mapping-rules";

describe("mapping rules", () => {
  it("defaults omitted transforms to identity", () => {
    expect(mappingRulesSchema.parse([{
      sourcePath: "invoice.total",
      destinationPath: "amount",
    }])).toEqual([{
      sourcePath: "invoice.total",
      destinationPath: "amount",
      transform: { type: "identity" },
    }]);
  });

  it("rejects duplicate destination fields and unsupported transforms", () => {
    expect(mappingRulesSchema.safeParse([
      { sourcePath: "total", destinationPath: "amount" },
      { sourcePath: "subtotal", destinationPath: "amount" },
    ]).success).toBe(false);
    expect(mappingRulesSchema.safeParse([{
      sourcePath: "total",
      destinationPath: "amount",
      transform: { type: "execute", code: "unsafe" },
    }]).success).toBe(false);
    expect(mappingRulesSchema.safeParse([{
      sourcePath: "total",
      destinationPath: "reference",
      transform: { type: "regexExtract", pattern: "(a|aa)+$" },
    }]).success).toBe(false);
  });

  it("flattens object and array schemas to field paths", () => {
    expect(schemaFieldPaths({
      type: "object",
      properties: {
        total: { type: "number" },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { description: { type: "string" } },
          },
        },
      },
    })).toEqual(["total", "lines", "lines[]", "lines[].description"]);
  });
});
