import { describe, expect, it } from "vitest";
import { evaluateConnectionHealth } from "../../src/connectors/health-state";

describe("connection health state", () => {
  it("notifies on the first failure and pauses after repeated failed checks", () => {
    expect(evaluateConnectionHealth("active", 0, false)).toEqual({
      failures: 1,
      status: "active",
      shouldNotify: true,
    });
    expect(evaluateConnectionHealth("active", 1, false)).toEqual({
      failures: 2,
      status: "active",
      shouldNotify: false,
    });
    expect(evaluateConnectionHealth("active", 2, false)).toEqual({
      failures: 3,
      status: "paused",
      shouldNotify: true,
    });
  });

  it("clears failure state after a successful check", () => {
    expect(evaluateConnectionHealth("paused", 3, true)).toEqual({
      failures: 0,
      status: "active",
      shouldNotify: false,
    });
  });
});
