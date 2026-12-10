import { describe, expect, it } from "vitest";
import { ConnectorConfigError, splitConnectorSecrets } from "../../src/connectors/config";
import { createWebhookConnector } from "../../src/connectors/webhook";

describe("connector connection configuration", () => {
  it("separates schema-marked secrets from the public stored configuration", () => {
    const connector = createWebhookConnector();
    const config = connector.configSchema.parse({
      url: "https://destination.example.test/hook",
      signingSecret: "private-signing-value",
    });
    const { publicConfig, secrets } = splitConnectorSecrets(connector, config);

    expect(publicConfig).toMatchObject({
      url: "https://destination.example.test/hook",
      bodyFormat: "json",
      headers: {},
    });
    expect(secrets).toMatchObject({
      signingSecret: "private-signing-value",
      secretHeadersJson: "{}",
    });
    expect(JSON.stringify(publicConfig)).not.toContain("private-signing-value");
  });

  it("rejects sensitive values placed in ordinary headers", () => {
    const connector = createWebhookConnector();
    const config = connector.configSchema.parse({
      url: "https://destination.example.test/hook",
      signingSecret: "private-signing-value",
      headers: { Authorization: "Bearer private-token" },
    });

    expect(() => splitConnectorSecrets(connector, config)).toThrow(ConnectorConfigError);
  });
});
