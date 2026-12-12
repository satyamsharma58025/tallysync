import { describe, expect, it } from "vitest";
import { mappingPathsAffected, templateUpgradeGate } from "../src/templates/upgrade-evaluation";

describe("template upgrade evaluation", () => {
  it("allows regressions up to two F1 points and blocks larger drops", () => {
    expect(templateUpgradeGate(0.91, 0.89).allowed).toBe(true);
    expect(templateUpgradeGate(0.91, 0.889).allowed).toBe(false);
    expect(templateUpgradeGate(0.9, 0.95)).toMatchObject({
      beforeF1: 0.9,
      afterF1: 0.95,
      allowed: true,
    });
  });

  it("matches mappings against changed and renamed fields", () => {
    expect(mappingPathsAffected([
      { path: "vendor.display_name", previousPath: "vendor.name" },
      { path: "total" },
    ], ["vendor.name", "total", "currency"])).toEqual(["vendor.name", "total"]);
  });
});
