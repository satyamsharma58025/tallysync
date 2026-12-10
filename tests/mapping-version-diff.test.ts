import { describe, expect, it } from "vitest";
import { diffMappingRules } from "../src/connectors/mapping-version-diff";

describe("mapping version diff", () => {
  it("reports additions, removals and changed source/transform rules", () => {
    expect(diffMappingRules([
      { sourcePath: "old", destinationPath: "removed", transform: { type: "identity" } },
      { sourcePath: "before", destinationPath: "changed", transform: { type: "identity" } },
    ], [
      { sourcePath: "new", destinationPath: "added", transform: { type: "identity" } },
      {
        sourcePath: "after",
        destinationPath: "changed",
        transform: { type: "uppercase" },
      },
    ])).toMatchObject([
      { destinationPath: "added", type: "added" },
      { destinationPath: "changed", type: "changed" },
      { destinationPath: "removed", type: "removed" },
    ]);
  });

  it("ignores identical rules regardless of their array ordering", () => {
    const rule = { sourcePath: "name", destinationPath: "display_name", transform: { type: "identity" } as const };
    expect(diffMappingRules(
      [rule, { sourcePath: "total", destinationPath: "amount", transform: { type: "identity" } }],
      [{ sourcePath: "total", destinationPath: "amount", transform: { type: "identity" } }, rule],
    )).toEqual([]);
  });

  it("compares JSON transform values without depending on object-key order", () => {
    expect(diffMappingRules([{
      destinationPath: "metadata",
      transform: { type: "constant", value: { b: 2, a: 1 } },
    }], [{
      destinationPath: "metadata",
      transform: { type: "constant", value: { a: 1, b: 2 } },
    }])).toEqual([]);
  });
});
