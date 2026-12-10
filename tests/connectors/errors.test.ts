import { describe, expect, it } from "vitest";
import {
  ConnectorError,
  getConnectorErrorCode,
  getConnectorErrorPresentation,
} from "../../src/connectors/errors";

describe("connector error guidance", () => {
  it("provides actionable reconnect and mapping guidance", () => {
    expect(getConnectorErrorPresentation("TOKEN_EXPIRED")).toMatchObject({
      code: "TOKEN_EXPIRED",
      title: "Reconnect this account",
      action: "reconnect",
    });
    expect(getConnectorErrorPresentation("TYPE_MISMATCH")).toMatchObject({
      code: "TYPE_MISMATCH",
      title: "A mapped value has the wrong type",
      action: "edit_mapping",
    });
  });

  it("normalizes unknown failures without exposing arbitrary error text", () => {
    expect(getConnectorErrorCode(new Error("token=top-secret"))).toBe("UNKNOWN");
    expect(getConnectorErrorPresentation("constructor")).toMatchObject({
      code: "UNKNOWN",
      action: "none",
      cause: "The connector returned an error that could not be classified.",
    });
  });

  it("preserves connector-defined codes and retryability", () => {
    const error = new ConnectorError("RATE_LIMITED", "Please slow down.", true);
    expect(getConnectorErrorCode(error)).toBe("RATE_LIMITED");
    expect(error.retryable).toBe(true);
  });
});
