import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ConnectorError } from "../../src/connectors/errors";
import { createWebhookConnector, createWebhookSignature } from "../../src/connectors/webhook";
import {
  assertSafeDestination,
  createSafeHttpClient,
  isPublicAddress,
  type ResolvedAddress,
  type SafeHttpResponse,
} from "../../src/connectors/webhook/safe-http";

const publicAddress: ResolvedAddress = { address: "93.184.216.34", family: 4 };

describe("webhook SSRF protection", () => {
  it("rejects private, loopback, link-local, metadata, reserved and IPv4-mapped IPv6 addresses", () => {
    for (const address of [
      "10.0.0.2",
      "127.0.0.1",
      "169.254.169.254",
      "168.63.129.16",
      "192.168.1.1",
      "100.64.0.1",
      "224.0.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "2001:10::1",
      "2001:db8::1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(() => assertSafeDestination(new URL("http://example.com"))).toThrow(ConnectorError);
    expect(() => assertSafeDestination(new URL("https://metadata.google.internal/"))).toThrow(ConnectorError);
  });

  it("rejects mixed DNS answers and re-resolves before following a same-origin redirect", async () => {
    const resolveMixed = vi.fn(async () => [
      publicAddress,
      { address: "127.0.0.1", family: 4 as const },
    ]);
    const client = createSafeHttpClient({ resolve: resolveMixed });
    await expect(client.request("https://example.com/hook", {
      method: "POST",
      headers: {},
      body: "{}",
    })).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

    let resolutionCount = 0;
    const send = vi.fn(async (): Promise<SafeHttpResponse> => {
      if (send.mock.calls.length === 1) {
        return { status: 307, headers: { location: "/next" }, body: "" };
      }
      return { status: 200, headers: {}, body: "ok" };
    });
    const rebindingClient = createSafeHttpClient({
      resolve: async () => {
        resolutionCount += 1;
        return resolutionCount === 1 ? [publicAddress] : [{ address: "127.0.0.1", family: 4 }];
      },
      send,
    });
    await expect(rebindingClient.request("https://example.com/hook", {
      method: "POST",
      headers: {},
      body: "{}",
    })).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    expect(resolutionCount).toBe(2);
    expect(send).toHaveBeenCalledOnce();
  });

  it("blocks cross-origin redirects and oversized responses", async () => {
    const redirectClient = createSafeHttpClient({
      resolve: async () => [publicAddress],
      send: async () => ({
        status: 302,
        headers: { location: "https://other.example/hook" },
        body: "",
      }),
    });
    await expect(redirectClient.request("https://example.com/hook", {
      method: "POST",
      headers: {},
      body: "{}",
    })).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

    const largeResponseClient = createSafeHttpClient({
      resolve: async () => [publicAddress],
      send: async () => ({ status: 200, headers: {}, body: "too large" }),
    });
    await expect(largeResponseClient.request("https://example.com/hook", {
      method: "POST",
      headers: {},
      body: "{}",
      maxResponseBytes: 2,
    })).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
  });

  it("enforces the configured redirect count", async () => {
    let requestCount = 0;
    const redirectClient = createSafeHttpClient({
      resolve: async () => [publicAddress],
      send: async () => {
        requestCount += 1;
        return { status: 307, headers: { location: `/hop-${requestCount}` }, body: "" };
      },
    });
    await expect(redirectClient.request("https://example.com/hook", {
      method: "POST",
      headers: {},
      body: "{}",
      maxRedirects: 1,
    })).rejects.toMatchObject({ code: "DESTINATION_REJECTED" });
    expect(requestCount).toBe(2);
  });
});

describe("webhook connector", () => {
  const config = {
    url: "https://hooks.example.com/receive?credential=private-value",
    signingSecret: "webhook-signing-secret",
    bodyFormat: "json" as const,
    headers: { "X-Tenant-Label": "sample" },
    secretHeadersJson: "{}",
  };

  it("signs a timestamp and exact body with HMAC-SHA256", () => {
    const body = "{\"total\":42}";
    const timestamp = "1700000000";
    const expected = createHmac("sha256", config.signingSecret)
      .update(`${timestamp}.${body}`, "utf8")
      .digest("hex");
    expect(createWebhookSignature(body, config.signingSecret, timestamp)).toBe(expected);
    expect(createWebhookSignature(body, config.signingSecret, "1700000001")).not.toBe(expected);
  });

  it("previews JSON/XML requests without exposing URL or header secrets and sends signed idempotent requests", async () => {
    const request = vi.fn(async (_url: string | URL, options: { headers: Record<string, string>; body?: string }) => {
      expect(options.headers["x-tallysync-signature"]).toMatch(/^t=\d+,v1=[a-f0-9]{64}$/);
      return { status: 200, headers: { "x-request-id": "delivery-1", "content-type": "application/json" }, body: "ok" };
    });
    const client = {
      validate: vi.fn(async () => undefined),
      request,
    } as unknown as ReturnType<typeof createSafeHttpClient>;
    const connector = createWebhookConnector(client);
    const payload = { runId: "run-1", fields: { total: 42, vendor: "A&B" } };
    const preview = await connector.dryRun(payload, {
      ...config,
      secretHeadersJson: JSON.stringify({ "X-Private-Credential": "custom-header-secret" }),
    });
    expect(JSON.stringify(preview)).not.toContain("private-value");
    expect(JSON.stringify(preview)).not.toContain(config.signingSecret);
    expect(JSON.stringify(preview)).not.toContain("sample");
    expect(JSON.stringify(preview)).not.toContain("custom-header-secret");
    expect(JSON.stringify(preview)).toContain("application/json");

    const xmlPreview = await connector.dryRun(payload, { ...config, bodyFormat: "xml" });
    expect(JSON.stringify(xmlPreview)).toContain("&amp;");

    const deliveryConfig = {
      ...config,
      secretHeadersJson: JSON.stringify({ "X-Private-Credential": "custom-header-secret" }),
    };
    const delivered = await connector.deliver(payload, deliveryConfig, {
      idempotencyKey: "delivery-key",
      tenantId: "tenant-1",
      attempt: 1,
    });
    expect(delivered).toMatchObject({ status: "delivered", externalId: "delivery-1" });
    expect(delivered.response).not.toHaveProperty("body");
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]?.[1].headers["x-idempotency-key"]).toBe("delivery-key");
    expect(request.mock.calls[0]?.[1].headers["x-private-credential"]).toBe("custom-header-secret");
  });

  it("maps retryable and terminal response failures to actionable connector errors", async () => {
    const client = (status: number) => ({
      validate: async () => undefined,
      request: async () => ({ status, headers: {}, body: "" }),
    }) as unknown as ReturnType<typeof createSafeHttpClient>;
    const retryable = createWebhookConnector(client(503));
    await expect(retryable.deliver({}, config, {
      idempotencyKey: "key",
      tenantId: "tenant",
      attempt: 1,
    })).rejects.toMatchObject({ code: "HTTP_5XX", retryable: true });

    const terminal = createWebhookConnector(client(400));
    await expect(terminal.deliver({}, config, {
      idempotencyKey: "key",
      tenantId: "tenant",
      attempt: 1,
    })).rejects.toMatchObject({ code: "HTTP_4XX", retryable: false });
  });
});
