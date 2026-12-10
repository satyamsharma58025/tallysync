import { createHmac } from "node:crypto";
import { z } from "zod";
import { ConnectorError } from "../errors";
import { addConnectorHeader, mergeConfiguredHeaders, parseSecretHeaders } from "../http-headers";
import type { Connector } from "../types";
import { createSafeHttpClient, redactUrlQuery, safeHttpClient } from "./safe-http";

const webhookConfigSchema = z.object({
  url: z.string().url(),
  signingSecret: z.string().min(1).meta({ writeOnly: true }),
  bodyFormat: z.enum(["json", "xml"]).default("json"),
  headers: z.record(z.string(), z.string()).default({}),
  secretHeadersJson: z.string().default("{}").meta({ writeOnly: true }),
});

type WebhookConfig = z.infer<typeof webhookConfigSchema>;
type SafeClient = ReturnType<typeof createSafeHttpClient>;

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function serializeXmlEntry(name: string, value: unknown): string {
  if (Array.isArray(value)) {
    return `<entry key="${xmlEscape(name)}">${value.map((item) =>
      `<item>${serializeXmlEntry("value", item)}</item>`,
    ).join("")}</entry>`;
  }
  if (typeof value === "object" && value !== null) {
    return `<entry key="${xmlEscape(name)}">${Object.entries(value)
      .map(([key, child]) => serializeXmlEntry(key, child)).join("")}</entry>`;
  }
  if (value === null) return `<entry key="${xmlEscape(name)}" type="null"/>`;
  const type = typeof value;
  return `<entry key="${xmlEscape(name)}" type="${type}">${xmlEscape(String(value))}</entry>`;
}

function serializeBody(payload: unknown, format: WebhookConfig["bodyFormat"]) {
  if (format === "json") {
    try {
      return JSON.stringify(payload);
    } catch {
      throw new ConnectorError("INVALID_MAPPING", "Webhook payload is not valid JSON data.", false);
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?><payload>${serializeXmlEntry("data", payload)}</payload>`;
}

export function createWebhookSignature(body: string, signingSecret: string, timestamp: string) {
  return createHmac("sha256", signingSecret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

function previewHeaders(headers: Record<string, string>) {
  return Object.fromEntries(Object.keys(headers).map((name) => [name, "[REDACTED]"]));
}

export function createWebhookConnector(client: SafeClient = safeHttpClient): Connector<WebhookConfig> {
  return {
    id: "webhook",
    name: "Webhook",
    category: "webhook",
    authType: "none",
    configSchema: webhookConfigSchema,
    mappingTargetSchema: z.record(z.string(), z.unknown()),
    async test(config) {
      mergeConfiguredHeaders(config.headers, parseSecretHeaders(config.secretHeadersJson));
      await client.validate(config.url);
      return { status: "ok", message: "Webhook URL resolves to permitted public addresses; no delivery was sent." };
    },
    async dryRun(payload, config) {
      const requestHeaders = mergeConfiguredHeaders(
        config.headers,
        parseSecretHeaders(config.secretHeadersJson),
      );
      await client.validate(config.url);
      const body = serializeBody(payload, config.bodyFormat);
      addConnectorHeader(requestHeaders, "Content-Type", config.bodyFormat === "json" ? "application/json" : "application/xml");
      addConnectorHeader(requestHeaders, "X-TallySync-Timestamp", "[UNIX_TIMESTAMP]");
      addConnectorHeader(requestHeaders, "X-TallySync-Signature", "[HMAC_SHA256_REDACTED]");
      addConnectorHeader(requestHeaders, "X-Idempotency-Key", "[IDEMPOTENCY_KEY]");
      const headers = {
        ...previewHeaders(requestHeaders),
        "content-type": config.bodyFormat === "json" ? "application/json" : "application/xml",
        "x-tallysync-timestamp": "[UNIX_TIMESTAMP]",
        "x-tallysync-signature": "[HMAC_SHA256_REDACTED]",
        "x-idempotency-key": "[IDEMPOTENCY_KEY]",
      };
      return {
        supported: true,
        request: {
          method: "POST",
          url: redactUrlQuery(config.url),
          headers,
          body,
        },
        message: "Dry run validates and previews the request without sending it.",
      };
    },
    async deliver(payload, config, context) {
      const headers = mergeConfiguredHeaders(
        config.headers,
        parseSecretHeaders(config.secretHeadersJson),
      );
      const body = serializeBody(payload, config.bodyFormat);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = createWebhookSignature(body, config.signingSecret, timestamp);
      addConnectorHeader(headers, "Content-Type", config.bodyFormat === "json" ? "application/json" : "application/xml");
      addConnectorHeader(headers, "X-TallySync-Timestamp", timestamp);
      addConnectorHeader(headers, "X-TallySync-Signature", `t=${timestamp},v1=${signature}`);
      addConnectorHeader(headers, "X-Idempotency-Key", context.idempotencyKey);
      const response = await client.request(config.url, {
        method: "POST",
        headers,
        body,
        timeoutMs: 10_000,
        maxResponseBytes: 64 * 1024,
        maxRedirects: 3,
      });

      if (response.status >= 200 && response.status < 300) {
        return {
          status: "delivered",
          externalId: response.headers["x-request-id"],
          response: {
            status: response.status,
            contentType: response.headers["content-type"],
          },
          retryable: false,
        };
      }
      if (response.status === 408) {
        throw new ConnectorError("NETWORK_TIMEOUT", "Webhook destination timed out.", true);
      }
      if (response.status === 429) {
        throw new ConnectorError("RATE_LIMITED", "Webhook destination is rate-limiting requests.", true);
      }
      if (response.status >= 500) {
        throw new ConnectorError("HTTP_5XX", `Webhook returned HTTP ${response.status}.`, true);
      }
      throw new ConnectorError(
        response.status >= 400 ? "HTTP_4XX" : "DESTINATION_REJECTED",
        `Webhook returned HTTP ${response.status}.`,
        false,
      );
    },
  };
}

export const webhookConnector = createWebhookConnector();
