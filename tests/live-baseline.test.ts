import { describe, expect, it } from "vitest";
import { compareLiveBaseline, liveBaselineSchema } from "../eval/live-baseline";
import { liveTemplateAccuracyFromReport } from "../src/templates/live-evaluation";

describe("live evaluation baselines", () => {
  const baseline = liveBaselineSchema.parse({
    version: 1,
    acceptedAt: "2026-12-10T10:00:00.000Z",
    templates: { invoice: 0.94, receipt: 0.9 },
  });

  it("fails only when a template drops by more than two F1 points", () => {
    const result = compareLiveBaseline([
      { template: "invoice", f1: 0.92 },
      { template: "receipt", f1: 0.879 },
      { template: "new-template", f1: 0.8 },
    ], baseline);
    expect(result.regressions).toEqual([
      { template: "receipt", accepted: 0.9, current: 0.879 },
    ]);
    expect(result.unbaselined).toEqual(["new-template"]);
  });

  it("rejects malformed or out-of-range baseline values", () => {
    expect(liveBaselineSchema.safeParse({
      version: 1,
      acceptedAt: null,
      templates: { invoice: 1.1 },
    }).success).toBe(false);
  });

  it("only accepts explicit per-template live report metrics and versions", () => {
    const result = liveTemplateAccuracyFromReport({
      byTemplate: [{ template: "invoice", templateVersion: 2, f1: 0.93 }],
    });
    expect(result.get("invoice")).toEqual({ templateVersion: 2, f1: 0.93 });
    expect(() => liveTemplateAccuracyFromReport({
      byTemplate: [{ template: "invoice", templateVersion: 2, f1: 0.93, source: "snapshot" }],
    })).toThrow();
  });
});
