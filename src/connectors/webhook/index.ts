import { createHmac } from "node:crypto";
import { z } from "zod";
import { ConnectorError } from "../errors";
import type { Connector } from "../types";
import { createSafeHttpClient, safeHttpClient } from "./safe-http";

const webhookConfigSchema = z.object({
  url: z.string().url(),
  signingSecret: z.string().min(1),
  bodyFormat: z.enum(["json", "xml"]).default("json"),
  headers: z.record(z.string(), z.string()).default({}),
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

function validateConfiguredHeaders(headers: Record<string, string>) {
  const reserved = new Set([
    "connection",
    "content-length",
    "host",
    "transfer-encoding",
    "x-idempotency-key",
    "x-tallysync-signature",
    "x-tallysync-timestamp",
  ]);
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value)) {
      throw new ConnectorError("INVALID_MAPPING", "A configured request header is invalid.", false);
    }
    if (reserved.has(name.toLowerCase())) {
      throw new ConnectorError("INVALID_MAPPING", "A configured request header is reserved.", false);
    }
  }
}

function safePreviewUrl(value: string) {
  const target = new URL(value);
  if (target.search) target.search = "?[REDACTED]";
  return target.toString();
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
    async test(config) {
      validateConfiguredHeaders(config.headers);
      await client.validate(config.url);
      return { status: "ok", message: "Webhook destination is reachable by DNS and passes URL policy." };
    },
    async dryRun(payload, config) {
      validateConfiguredHeaders(config.headers);
      await client.validate(config.url);
      const body = serializeBody(payload, config.bodyFormat);
      const headers = {
        ...previewHeaders(config.headers),
        "Content-Type": config.bodyFormat === "json" ? "application/json" : "application/xml",
        "X-TallySync-Timestamp": "[UNIX_TIMESTAMP]",
        "X-TallySync-Signature": "[HMAC_SHA256_REDACTED]",
        "X-Idempotency-Key": "[IDEMPOTENCY_KEY]",
      };
      return {
        supported: true,
        request: {
          method: "POST",
          url: safePreviewUrl(config.url),
          headers,
          body,
        },
        message: "Dry run validates and previews the request without sending it.",
      };
    },
    async deliver(payload, config, context) {
      validateConfiguredHeaders(config.headers);
      const body = serializeBody(payload, config.bodyFormat);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = createWebhookSignature(body, config.signingSecret, timestamp);
      const response = await client.request(config.url, {
        method: "POST",
        headers: {
          ...config.headers,
          "Content-Type": config.bodyFormat === "json" ? "application/json" : "application/xml",
          "X-TallySync-Timestamp": timestamp,
          "X-TallySync-Signature": `t=${timestamp},v1=${signature}`,
          "X-Idempotency-Key": context.idempotencyKey,
        },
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
            body: response.body,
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
