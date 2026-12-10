import { describe, expect, it, vi } from "vitest";
import {
  createGoogleSheetsAuthorizationUrl,
  createGoogleSheetsConnector,
  exchangeGoogleSheetsAuthorizationCode,
  GOOGLE_SHEETS_SCOPES,
  refreshGoogleSheetsAccessToken,
  googleSheetsConnector,
} from "../../src/connectors/google-sheets";
import { connectorConfigJsonSchema } from "../../src/connectors/types";
import {
  safeHttpClient,
  type SafeHttpRequestOptions,
  type SafeHttpResponse,
} from "../../src/connectors/webhook/safe-http";

const payload = {
  fields: {
    invoiceNumber: "INV-204",
    vendor: "Example Supplies",
    "lineItems[0].description": "Paper",
    "lineItems[0].quantity": 2,
    "lineItems[0].total": 12,
    "lineItems[1].description": "Ink",
    "lineItems[1].quantity": 1,
    "lineItems[1].total": 8,
  },
};

function config(overrides: Record<string, unknown> = {}) {
  return createGoogleSheetsConnector().configSchema.parse({
    spreadsheetId: "sheet-id",
    sheetTitle: "Invoices",
    refreshToken: "encrypted-refresh-token",
    clientId: "client-id",
    clientSecret: "client-secret",
    ...overrides,
  });
}

function mockClient(responses: Array<Partial<SafeHttpResponse> & Pick<SafeHttpResponse, "status">>) {
  const calls: Array<{ url: URL; options: SafeHttpRequestOptions }> = [];
  const request = vi.fn(async (target: string | URL, options: SafeHttpRequestOptions) => {
    calls.push({ url: new URL(target), options });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected Google API request.");
    return {
      status: response.status,
      headers: response.headers ?? {},
      body: response.body ?? "",
    };
  });
  return {
    calls,
    client: {
      validate: vi.fn(async () => undefined),
      request,
    } as unknown as typeof safeHttpClient,
  };
}

function tokenResponse() {
  return { status: 200, body: "{\"access_token\":\"access-token\"}" };
}

describe("Google Sheets OAuth", () => {
  it("requests only per-file drive access and offline consent with state", () => {
    expect(GOOGLE_SHEETS_SCOPES).toEqual(["https://www.googleapis.com/auth/drive.file"]);
    const url = new URL(createGoogleSheetsAuthorizationUrl(
      "client-id",
      "https://app.example.com/api/connections/google/callback",
      "state-that-is-at-least-thirty-two-characters",
    ));
    expect(url.searchParams.get("scope")).toBe(GOOGLE_SHEETS_SCOPES[0]);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("state-that-is-at-least-thirty-two-characters");
    expect(connectorConfigJsonSchema(googleSheetsConnector)).toMatchObject({
      properties: {
        refreshToken: { writeOnly: true },
        clientSecret: { writeOnly: true },
      },
    });
  });

  it("exchanges auth codes for refresh credentials and refreshes access tokens", async () => {
    const exchange = mockClient([{
      status: 200,
      body: "{\"access_token\":\"initial-access\",\"refresh_token\":\"offline-refresh\",\"expires_in\":3600}",
    }]);
    const tokens = await exchangeGoogleSheetsAuthorizationCode({
      code: "authorization-code",
      clientId: "client-id",
      clientSecret: "client-secret",
      redirectUri: "https://app.example.com/callback",
    }, exchange.client);
    expect(tokens).toMatchObject({
      accessToken: "initial-access",
      refreshToken: "offline-refresh",
      expiresIn: 3600,
    });
    expect(exchange.calls[0]?.options.body).toContain("grant_type=authorization_code");
    expect(exchange.calls[0]?.options.body).toContain("client_secret=client-secret");

    const refresh = mockClient([tokenResponse()]);
    await expect(refreshGoogleSheetsAccessToken(config(), refresh.client)).resolves.toBe("access-token");
    expect(refresh.calls[0]?.options.body).toContain("grant_type=refresh_token");
    expect(refresh.calls[0]?.options.body).toContain("refresh_token=encrypted-refresh-token");
  });
});

describe("Google Sheets connector", () => {
  it("lists worksheet tabs using a refreshed token and tests the selected tab", async () => {
    const mocked = mockClient([
      tokenResponse(),
      { status: 200, body: "{\"sheets\":[{\"properties\":{\"title\":\"Invoices\"}},{\"properties\":{\"title\":\"Archive\"}}]}" },
      tokenResponse(),
      { status: 200, body: "{\"sheets\":[{\"properties\":{\"title\":\"Invoices\"}}]}" },
    ]);
    const connector = createGoogleSheetsConnector(mocked.client);
    await expect(connector.listTabs(config())).resolves.toEqual(["Invoices", "Archive"]);
    await expect(connector.test(config())).resolves.toMatchObject({ status: "ok" });
    expect(mocked.calls).toHaveLength(4);
    expect(mocked.calls[1]?.url.searchParams.get("fields")).toBe("sheets.properties.title");
  });

  it("writes headers automatically and appends line items as RAW rows", async () => {
    const mocked = mockClient([
      tokenResponse(),
      { status: 200, body: "{}" },
      { status: 200, body: "{}" },
      { status: 200, body: "{\"values\":[]}" },
      { status: 200, body: "{\"updates\":{\"updatedRange\":\"'Invoices'!A2:F3\"}}" },
    ]);
    const connector = createGoogleSheetsConnector(mocked.client);
    const result = await connector.deliver(payload, config(), {
      tenantId: "tenant-1",
      idempotencyKey: "delivery-key",
      attempt: 1,
    });
    expect(result).toMatchObject({
      status: "delivered",
      externalId: "'Invoices'!A2:F3",
      response: { mode: "append", duplicate: false },
    });
    const headerWrite = mocked.calls[2];
    expect(headerWrite?.options.method).toBe("PUT");
    expect(JSON.parse(headerWrite?.options.body ?? "{}").values).toEqual([[
      "invoiceNumber",
      "vendor",
      "lineItems.description",
      "lineItems.quantity",
      "lineItems.total",
      "__tallysync_idempotency_key",
    ]]);
    const append = mocked.calls[4];
    expect(append?.url.toString()).toContain(":append");
    expect(append?.url.searchParams.get("valueInputOption")).toBe("RAW");
    expect(JSON.parse(append?.options.body ?? "{}").values).toEqual([
      ["INV-204", "Example Supplies", "Paper", 2, 12, "delivery-key"],
      ["INV-204", "Example Supplies", "Ink", 1, 8, "delivery-key"],
    ]);
  });

  it("deduplicates retried appends and upserts matching key rows", async () => {
    const appendClient = mockClient([
      tokenResponse(),
      {
        status: 200,
        body: "{\"values\":[[\"invoiceNumber\",\"vendor\",\"lineItems.description\",\"lineItems.quantity\",\"lineItems.total\",\"__tallysync_idempotency_key\"]]}",
      },
      { status: 200, body: "{\"values\":[[\"delivery-key\"]]}" },
    ]);
    const connector = createGoogleSheetsConnector(appendClient.client);
    const duplicate = await connector.deliver(payload, config(), {
      tenantId: "tenant-1",
      idempotencyKey: "delivery-key",
      attempt: 2,
    });
    expect(duplicate.response).toMatchObject({ duplicate: true });
    expect(appendClient.calls).toHaveLength(3);

    const upsertClient = mockClient([
      tokenResponse(),
      { status: 200, body: "{\"values\":[[\"invoiceNumber\",\"vendor\",\"total\"]]}" },
      { status: 200, body: "{\"values\":[[\"INV-204\"]]}" },
      { status: 200, body: "{\"totalUpdatedRows\":1}" },
    ]);
    const upsertConnector = createGoogleSheetsConnector(upsertClient.client);
    const upsertResult = await upsertConnector.deliver({
      fields: { invoiceNumber: "INV-204", vendor: "Example Supplies", total: 20 },
    }, config({ mode: "upsert", keyColumn: "invoiceNumber" }), {
      tenantId: "tenant-1",
      idempotencyKey: "upsert-key",
      attempt: 1,
    });
    expect(upsertResult.response).toMatchObject({ mode: "upsert", duplicate: false });
    expect(upsertClient.calls[3]?.url.toString()).toContain("values:batchUpdate");
    expect(JSON.parse(upsertClient.calls[3]?.options.body ?? "{}").data[0]).toMatchObject({
      range: "'Invoices'!A2:C2",
      values: [["INV-204", "Example Supplies", 20]],
    });
  });

  it("previews output without sending and rejects upserts without a key", async () => {
    const mocked = mockClient([]);
    const connector = createGoogleSheetsConnector(mocked.client);
    const preview = await connector.dryRun(payload, config());
    expect(preview).toMatchObject({
      supported: true,
      request: { mode: "append", sheetTitle: "Invoices" },
    });
    expect(mocked.calls).toHaveLength(0);
    expect(() => connector.configSchema.parse({
      ...config(),
      mode: "upsert",
    })).toThrow();
    await expect(connector.dryRun(payload, config({
      mode: "upsert",
      keyColumn: "missing",
    }))).rejects.toMatchObject({ code: "REQUIRED_FIELD_MISSING" });
  });
});
