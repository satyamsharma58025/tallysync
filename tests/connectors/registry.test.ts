import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ConnectorRegistry } from "../../src/connectors/registry";
import { connectorConfigJsonSchema, type Connector } from "../../src/connectors/types";

function makeConnector(id: string): Connector<{ endpoint: string }> {
  return {
    id,
    name: "Test connector",
    category: "test",
    authType: "none",
    configSchema: z.object({ endpoint: z.url() }),
    mappingTargetSchema: z.object({ name: z.string() }),
    async test() {
      return { status: "ok" };
    },
    async dryRun() {
      return { supported: true };
    },
    async deliver() {
      return { status: "delivered", retryable: false };
    },
  };
}

describe("connector registry", () => {
  it("loads plugins lazily once and exposes the config schema as JSON Schema", async () => {
    const load = vi.fn(async () => makeConnector("example"));
    const registry = new ConnectorRegistry([{ id: "example", load }]);

    expect(registry.list()).toEqual(["example"]);
    expect(load).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([registry.get("example"), registry.get("example")]);

    expect(first).toBe(second);
    expect(load).toHaveBeenCalledOnce();
    expect(connectorConfigJsonSchema(first)).toMatchObject({
      type: "object",
      properties: { endpoint: { type: "string", format: "uri" } },
      required: ["endpoint"],
    });
  });

  it("rejects duplicate ids, unknown plugins and mismatched loader ids", async () => {
    const registry = new ConnectorRegistry([{ id: "first", load: async () => makeConnector("first") }]);
    expect(() => registry.register("first", async () => makeConnector("first")))
      .toThrow("Connector first is already registered.");
    await expect(registry.get("missing")).rejects.toThrow("Connector missing is not registered.");

    const mismatched = new ConnectorRegistry([{ id: "first", load: async () => makeConnector("other") }]);
    await expect(mismatched.get("first")).rejects.toThrow("Connector loader first returned other.");
  });

  it("loads the download exporter lazily through the shared registry", async () => {
    const { connectorRegistry } = await import("../../src/connectors");
    const connector = await connectorRegistry.get("download");

    expect(connector.id).toBe("download");
    expect(connector.renderOutput).toBeTypeOf("function");
    expect((await connectorRegistry.get("webhook")).id).toBe("webhook");
    expect((await connectorRegistry.get("rest")).id).toBe("rest");
    expect((await connectorRegistry.get("email")).id).toBe("email");
    expect((await connectorRegistry.get("google-sheets")).id).toBe("google-sheets");
  });
});
