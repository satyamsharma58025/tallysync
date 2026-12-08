import { describe, expect, it } from "vitest";
import { estimateClaudeCostUsd } from "../src/extraction/pricing";

describe("Claude extraction cost estimation", () => {
  it("records model-specific input and output token costs", () => {
    expect(estimateClaudeCostUsd("claude-sonnet-4-6", 1_000, 1_000)).toBe("0.018000");
    expect(estimateClaudeCostUsd("claude-sonnet-4-5-20250929", 1_000, 1_000)).toBe("0.018000");
    expect(estimateClaudeCostUsd("claude-haiku-5-5", 1_000, 1_000)).toBe("0.000600");
  });

  it("does not silently price unrecognized models", () => {
    expect(() => estimateClaudeCostUsd("custom-claude-model", 1_000, 1_000))
      .toThrow("No token pricing is configured");
  });
});
