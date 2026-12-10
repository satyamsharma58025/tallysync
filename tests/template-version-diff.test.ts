import { describe, expect, it } from "vitest";
import { diffTemplateVersions } from "../src/templates/version-diff";

describe("template version differences", () => {
  it("reports additions, removals, renames, type changes, required changes and rules", () => {
    const result = diffTemplateVersions(
      {
        type: "object",
        properties: {
          vendor: { type: "string", description: "Supplier name." },
          total: { type: "number", description: "Invoice total." },
          optional: { type: "string" },
          legacy_code: { type: "string" },
        },
        required: ["vendor", "total"],
      },
      [{ type: "required", path: "total" }],
      {
        type: "object",
        properties: {
          supplier: { type: "string", description: "Supplier name." },
          total: { type: "string", description: "Invoice total." },
          optional: { type: "string" },
          currency: { type: "string" },
          reference: { type: "string" },
        },
        required: ["total", "currency", "optional"],
      },
      [{ type: "required", path: "currency" }],
    );
    expect(result.breaking).toBe(true);
    expect(result.changes.map(({ type }) => type)).toEqual(expect.arrayContaining([
      "renamed",
      "removed",
      "type_changed",
      "added",
      "required_changed",
      "rules_changed",
    ]));
    expect(result.changes).toContainEqual(expect.objectContaining({
      type: "renamed",
      previousPath: "vendor",
      path: "supplier",
      breaking: true,
    }));
    expect(result.changes).toContainEqual(expect.objectContaining({
      type: "removed",
      path: "legacy_code",
      breaking: true,
    }));
    expect(result.changes).toContainEqual(expect.objectContaining({
      type: "added",
      path: "reference",
      breaking: false,
    }));
  });

  it("treats optional additions and key-order-only rule changes as nonbreaking", () => {
    const result = diffTemplateVersions(
      { type: "object", properties: { total: { type: "number" } } },
      [{ type: "required", path: "total", severity: "error" }],
      {
        type: "object",
        properties: {
          total: { type: "number" },
          note: { type: "string" },
        },
      },
      [{ severity: "error", path: "total", type: "required" }],
    );
    expect(result).toEqual({
      breaking: false,
      changes: [{
        type: "added",
        path: "note",
        details: "note was added (string).",
        breaking: false,
      }],
    });
  });
});
