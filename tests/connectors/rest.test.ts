import { describe, expect, it, vi } from "vitest";
import { connectorConfigJsonSchema } from "../../src/connectors/types";
import { createRestConnector, renderRestBodyTemplate } from "../../src/connectors/rest";
import { safeHttpClient } from "../../src/connectors/webhook/safe-http";

const payload = {
  fields: {
    total: 42,
    vendor: "Example & Sons",
    details: { currency: "USD" },
  },
};
type MockRequestOptions = { method: string; headers: Record<string, string>; body?: string };

function config(overrides: Record<string, unknown> = {}) {
  return createRestConnector().configSchema.parse({
    url: "https://api.example.com/invoices",
    bodyTemplate: "{\"amount\":\"{{fields.total}}\",\"vendor\":\"{{fields.vendor}}\"}",
    ...overrides,
  });
}

function mockClient(
  respond: (url: string | URL, options: { method: string; headers: Record<string, string>; body?: string }) =>
    Promise<{ status: number; headers: Record<string, string>; body: string }>,
) {
  return {
    validate: vi.fn(async () => undefined),
    request: vi.fn(respond),
  } as unknown as typeof safeHttpClient;
}

describe("REST body templates", () => {
  it("substitutes data without evaluating expressions and preserves typed values", () => {
    expect(renderRestBodyTemplate(
      "{\"amount\":\"{{fields.total}}\",\"details\":\"{{fields.details}}\"}",
      payload,
    )).toBe("{\"amount\":42,\"details\":{\"currency\":\"USD\"}}");
    expect(renderRestBodyTemplate(
      "{\"label\":\"Vendor {{fields.vendor}}\"}",
      payload,
    )).toBe("{\"label\":\"Vendor Example & Sons\"}");
  });

  it("rejects malformed, missing, and prototype-based template paths", () => {
    expect(() => renderRestBodyTemplate("{not-json", payload))
      .toThrow("must be valid JSON");
    expect(() => renderRestBodyTemplate("{\"amount\":\"{{fields.missing}}\"}", payload))
      .toThrow("is missing");
    expect(() => renderRestBodyTemplate("{\"value\":\"{{fields.constructor}}\"}", payload))
      .toThrow("is missing");
  });
});

describe("REST connector", () => {
  it("builds API-key requests with idempotency and redacts credentials in dry-run", async () => {
    const calls: Array<{ url: string | URL; options: MockRequestOptions }> = [];
    const request = vi.fn(async (url: string | URL, options: MockRequestOptions) => {
      calls.push({ url, options });
      return {
        status: 201,
        headers: { "x-request-id": "api-1", "content-type": "application/json" },
        body: "{\"id\":\"created\"}",
      };
    });
    const connector = createRestConnector(mockClient(request));
    const apiConfig = config({
      authType: "apiKey",
      apiKey: "api-key-secret",
      headers: { "X-Tenant": "private-header" },
      secretHeadersJson: JSON.stringify({ "X-Private-Credential": "custom-secret" }),
      responseAssertion: { expectedStatusCodes: [201], jsonPath: "id" },
    });
    const preview = await connector.dryRun(payload, apiConfig);
    expect(JSON.stringify(preview)).not.toContain("api-key-secret");
    expect(JSON.stringify(preview)).not.toContain("custom-secret");
    expect(JSON.stringify(preview)).not.toContain("private-header");
    expect(JSON.stringify(preview)).toContain("x-api-key");

    const result = await connector.deliver(payload, apiConfig, {
      idempotencyKey: "rest-idempotency-key",
      tenantId: "tenant-1",
      attempt: 1,
    });
    expect(result).toMatchObject({ status: "delivered", externalId: "api-1" });
    expect(result.response).not.toHaveProperty("body");
    expect(request).toHaveBeenCalledOnce();
    expect(calls[0]?.options.headers).toMatchObject({
      "x-api-key": "api-key-secret",
      "x-idempotency-key": "rest-idempotency-key",
      "x-private-credential": "custom-secret",
    });
    expect(calls[0]?.options.body).toBe("{\"amount\":42,\"vendor\":\"Example & Sons\"}");
  });

  it("supports bearer and basic authentication without returning credentials", async () => {
    const calls: Array<{ url: string | URL; options: MockRequestOptions }> = [];
    const request = vi.fn(async (url: string | URL, options: MockRequestOptions) => {
      calls.push({ url, options });
      return { status: 200, headers: {}, body: "" };
    });
    const connector = createRestConnector(mockClient(request));
    const context = { idempotencyKey: "key", tenantId: "tenant", attempt: 1 };
    await connector.deliver(payload, config({
      authType: "bearer",
      bearerToken: "bearer-secret",
    }), context);
    expect(calls[0]?.options.headers.authorization).toBe("Bearer bearer-secret");

    await connector.deliver(payload, config({
      authType: "basic",
      username: "basic-user",
      password: "basic-password",
    }), context);
    expect(calls[1]?.options.headers.authorization)
      .toBe(`Basic ${Buffer.from("basic-user:basic-password").toString("base64")}`);
  });

  it("requires sensitive custom headers to use the encrypted secret-header field", async () => {
    const connector = createRestConnector(mockClient(async () => ({
      status: 200,
      headers: {},
      body: "",
    })));
    await expect(connector.dryRun(payload, config({
      headers: { Authorization: "plaintext-token" },
    }))).rejects.toMatchObject({ code: "INVALID_MAPPING" });
  });

  it("uses OAuth client credentials at a safely validated token endpoint", async () => {
    const calls: Array<{ url: string | URL; options: MockRequestOptions }> = [];
    const request = vi.fn(async (url: string | URL, options: MockRequestOptions) => {
      calls.push({ url, options });
      if (String(url).includes("/oauth/token")) {
        return { status: 200, headers: {}, body: "{\"access_token\":\"runtime-token\"}" };
      }
      return { status: 200, headers: {}, body: "{\"id\":\"created\"}" };
    });
    const connector = createRestConnector(mockClient(request));
    const oauthConfig = config({
      authType: "oauth2",
      tokenUrl: "https://api.example.com/oauth/token",
      clientId: "client-id",
      clientSecret: "client-secret",
      scope: "records.write",
      responseAssertion: { expectedStatusCodes: [200], jsonPath: "id" },
    });
    expect((await connector.test(oauthConfig)).status).toBe("ok");
    await connector.deliver(payload, oauthConfig, {
      idempotencyKey: "key",
      tenantId: "tenant",
      attempt: 1,
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(calls[0]?.options.body).toContain("client_secret=client-secret");
    expect(calls[2]?.options.headers.authorization).toBe("Bearer runtime-token");
    expect(JSON.stringify(await connector.dryRun(payload, oauthConfig))).not.toContain("runtime-token");
  });

  it("fails when the response status or required JSON path does not match", async () => {
    const connector = createRestConnector(mockClient(async () => ({
      status: 200,
      headers: {},
      body: "{\"message\":\"ok\"}",
    })));
    await expect(connector.deliver(payload, config({
      responseAssertion: { expectedStatusCodes: [201] },
    }), { idempotencyKey: "key", tenantId: "tenant", attempt: 1 }))
      .rejects.toMatchObject({ code: "DESTINATION_REJECTED", retryable: false });
    await expect(connector.deliver(payload, config({
      responseAssertion: { expectedStatusCodes: [200], jsonPath: "id" },
    }), { idempotencyKey: "key", tenantId: "tenant", attempt: 1 }))
      .rejects.toMatchObject({ code: "DESTINATION_REJECTED", retryable: false });
  });

  it("exposes a JSON Schema while marking credentials write-only", () => {
    const schema = connectorConfigJsonSchema(createRestConnector());
    expect(schema).toMatchObject({
      type: "object",
      properties: {
        apiKey: { writeOnly: true },
        bearerToken: { writeOnly: true },
        secretHeadersJson: { writeOnly: true },
        password: { writeOnly: true },
        clientSecret: { writeOnly: true },
      },
    });
  });
});
