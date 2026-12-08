import { describe, expect, it } from "vitest";
import { buildReviewChanges } from "../src/review/corrections";

describe("review correction validation", () => {
  it("records only valid field-level changes with before and after values", () => {
    const result = buildReviewChanges([
      { id: "field-name", path: "vendor.name", value: "Example Vendor" },
      { id: "field-total", path: "total", value: 10 },
    ], {
      "vendor.name": "Corrected Vendor",
      total: 10,
    });

    expect(result).toEqual({
      ok: true,
      changes: [{
        path: "vendor.name",
        from: "Example Vendor",
        to: "Corrected Vendor",
      }],
    });
  });

  it("rejects unknown paths, composite values, and type changes", () => {
    const fields = [{ id: "field-total", path: "total", value: 10 }];
    expect(buildReviewChanges(fields, { missing: 1 })).toMatchObject({ ok: false });
    expect(buildReviewChanges(fields, { total: { value: 11 } })).toMatchObject({ ok: false });
    expect(buildReviewChanges(fields, { total: "11" })).toMatchObject({
      ok: false,
      error: "Correction for total has the wrong value type.",
    });
  });
});
