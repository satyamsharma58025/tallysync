import { z } from "zod";
import { ConnectorError } from "../errors";
import {
  addConnectorHeader,
  mergeConfiguredHeaders,
  parseSecretHeaders,
} from "../http-headers";
import type { Connector } from "../types";
import { redactUrlQuery, safeHttpClient } from "../webhook/safe-http";

const authTypes = ["none", "apiKey", "bearer", "basic", "oauth2"] as const;
const pathSchema = z.string().regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/);
const restConfigSchema = z.object({
  url: z.string().url(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  authType: z.enum(authTypes).default("none"),
  headers: z.record(z.string(), z.string()).default({}),
  secretHeadersJson: z.string().default("{}").meta({ writeOnly: true }),
  bodyTemplate: z.string().min(2).max(64 * 1024),
  apiKeyHeader: z.string().default("X-API-Key"),
  apiKey: z.string().optional().meta({ writeOnly: true }),
  bearerToken: z.string().optional().meta({ writeOnly: true }),
  username: z.string().optional().meta({ writeOnly: true }),
  password: z.string().optional().meta({ writeOnly: true }),
  tokenUrl: z.string().url().optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional().meta({ writeOnly: true }),
  scope: z.string().optional(),
  responseAssertion: z.object({
    expectedStatusCodes: z.array(z.number().int().min(100).max(599)).min(1)
      .default([200, 201, 202, 204]),
    jsonPath: pathSchema.optional(),
  }).default({ expectedStatusCodes: [200, 201, 202, 204] }),
}).superRefine((config, context) => {
  const requiredByAuth: Record<typeof config.authType, string[]> = {
    none: [],
    apiKey: ["apiKey"],
    bearer: ["bearerToken"],
    basic: ["username", "password"],
    oauth2: ["tokenUrl", "clientId", "clientSecret"],
  };
  for (const field of requiredByAuth[config.authType]) {
    if (!config[field as keyof typeof config]) {
      context.addIssue({
        code: "custom",
        path: [field],
        message: `${field} is required for ${config.authType} authentication.`,
      });
    }
  }
});

type RestConfig = z.infer<typeof restConfigSchema>;
type HttpClient = typeof safeHttpClient;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  let current = value;
  for (const segment of path.split(".")) {
    if (!isRecord(current) && !Array.isArray(current)) return { found: false };
    if (!Object.hasOwn(current, segment)) return { found: false };
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function resolveTemplateValue(value: unknown, payload: unknown): unknown {
  if (Array.isArray(value)) return value.map((child) => resolveTemplateValue(child, payload));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key,
      resolveTemplateValue(child, payload),
    ]));
  }
  if (typeof value !== "string") return value;
  const fullMatch = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/.exec(value);
  if (fullMatch) {
    const resolved = getPath(payload, fullMatch[1]);
    if (!resolved.found) {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `Template source ${fullMatch[1]} is missing.`, false);
    }
    return resolved.value;
  }
  const interpolated = value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_token, path: string) => {
    const resolved = getPath(payload, path);
    if (!resolved.found) {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `Template source ${path} is missing.`, false);
    }
    if (resolved.value !== null && typeof resolved.value === "object") {
      throw new ConnectorError("TYPE_MISMATCH", `Template source ${path} must be a scalar value.`, false);
    }
    return resolved.value === null ? "" : String(resolved.value);
  });
  if (/\{\{|\}\}/.test(interpolated)) {
    throw new ConnectorError("INVALID_MAPPING", "The REST body template contains an invalid placeholder.", false);
  }
  return interpolated;
}

export function renderRestBodyTemplate(template: string, payload: unknown) {
  let parsedTemplate: unknown;
  try {
    parsedTemplate = JSON.parse(template);
  } catch {
    throw new ConnectorError("INVALID_MAPPING", "The REST body template must be valid JSON.", false);
  }
  const rendered = resolveTemplateValue(parsedTemplate, payload);
  const body = JSON.stringify(rendered);
  if (body === undefined) {
    throw new ConnectorError("INVALID_MAPPING", "The REST body template did not produce JSON data.", false);
  }
  return body;
}

function previewHeaders(headers: Record<string, string>, contentType: string) {
  return {
    ...Object.fromEntries(Object.keys(headers).map((name) => [name, "[REDACTED]"])),
    "content-type": contentType,
    "x-idempotency-key": "[IDEMPOTENCY_KEY]",
  };
}

function assertResponsePath(body: string, path: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ConnectorError("DESTINATION_REJECTED", "The response did not contain valid JSON.", false);
  }
  if (!getPath(parsed, path).found) {
    throw new ConnectorError("DESTINATION_REJECTED", `The response is missing required field ${path}.`, false);
  }
}

function throwForHttpStatus(status: number) {
  if (status === 401) throw new ConnectorError("AUTHENTICATION_FAILED", "The REST destination rejected authentication.", false);
  if (status === 403) throw new ConnectorError("AUTHORIZATION_FAILED", "The REST destination denied access.", false);
  if (status === 408) throw new ConnectorError("NETWORK_TIMEOUT", "The REST destination timed out.", true);
  if (status === 429) throw new ConnectorError("RATE_LIMITED", "The REST destination is rate-limiting requests.", true);
  if (status >= 500) throw new ConnectorError("HTTP_5XX", `The REST destination returned HTTP ${status}.`, true);
  if (status >= 400) throw new ConnectorError("HTTP_4XX", `The REST destination returned HTTP ${status}.`, false);
  throw new ConnectorError("DESTINATION_REJECTED", `The REST destination returned unexpected HTTP ${status}.`, false);
}

function configHeaders(config: RestConfig) {
  return mergeConfiguredHeaders(config.headers, parseSecretHeaders(config.secretHeadersJson));
}

async function oauthToken(config: RestConfig, client: HttpClient) {
  if (!config.tokenUrl || !config.clientId || !config.clientSecret) {
    throw new ConnectorError("INVALID_CREDENTIALS", "OAuth client credentials are incomplete.", false);
  }
  const form = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  if (config.scope) form.set("scope", config.scope);
  const response = await client.request(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    timeoutMs: 10_000,
    maxResponseBytes: 64 * 1024,
    maxRedirects: 3,
  });
  if (response.status < 200 || response.status >= 300) throwForHttpStatus(response.status);
  let tokenResponse: unknown;
  try {
    tokenResponse = JSON.parse(response.body);
  } catch {
    throw new ConnectorError("AUTHENTICATION_FAILED", "The OAuth token endpoint returned invalid JSON.", false);
  }
  if (!isRecord(tokenResponse) || typeof tokenResponse.access_token !== "string" || !tokenResponse.access_token) {
    throw new ConnectorError("AUTHENTICATION_FAILED", "The OAuth token response did not contain an access token.", false);
  }
  return tokenResponse.access_token;
}

async function authHeader(config: RestConfig, client: HttpClient): Promise<[string, string] | null> {
  if (config.authType === "none") return null;
  if (config.authType === "apiKey") {
    if (!config.apiKey) throw new ConnectorError("INVALID_CREDENTIALS", "An API key is required.", false);
    return [config.apiKeyHeader, config.apiKey];
  }
  if (config.authType === "bearer") {
    if (!config.bearerToken) throw new ConnectorError("INVALID_CREDENTIALS", "A bearer token is required.", false);
    return ["Authorization", `Bearer ${config.bearerToken}`];
  }
  if (config.authType === "basic") {
    if (!config.username || !config.password) {
      throw new ConnectorError("INVALID_CREDENTIALS", "A username and password are required.", false);
    }
    return ["Authorization", `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`];
  }
  const token = await oauthToken(config, client);
  return ["Authorization", `Bearer ${token}`];
}

function buildHeaders(config: RestConfig, auth: [string, string] | null, idempotencyKey?: string) {
  const headers = configHeaders(config);
  addConnectorHeader(headers, "Content-Type", "application/json");
  if (auth) addConnectorHeader(headers, auth[0], auth[1]);
  if (idempotencyKey) addConnectorHeader(headers, "X-Idempotency-Key", idempotencyKey);
  return headers;
}

function previewAuthHeader(config: RestConfig): [string, string] | null {
  if (config.authType === "none") return null;
  if (config.authType === "apiKey") return [config.apiKeyHeader, "[REDACTED]"];
  return ["Authorization", "[REDACTED]"];
}

export function createRestConnector(client: HttpClient = safeHttpClient): Connector<RestConfig> {
  return {
    id: "rest",
    name: "REST API",
    category: "rest",
    authType: "apiKey",
    configSchema: restConfigSchema,
    async test(config) {
      await client.validate(config.url);
      buildHeaders(config, await authHeader(config, client));
      return {
        status: "ok",
        message: config.authType === "oauth2"
          ? "OAuth token was acquired and the REST URL passed network policy."
          : "REST URL and request configuration passed validation; no delivery was sent.",
      };
    },
    async dryRun(payload, config) {
      await client.validate(config.url);
      if (config.authType === "oauth2" && config.tokenUrl) await client.validate(config.tokenUrl);
      const body = renderRestBodyTemplate(config.bodyTemplate, payload);
      const headers = buildHeaders(config, previewAuthHeader(config), "[IDEMPOTENCY_KEY]");
      return {
        supported: true,
        request: {
          method: config.method,
          url: redactUrlQuery(config.url),
          headers: previewHeaders(headers, "application/json"),
          body,
        },
        message: "Dry run renders and validates the request without sending it.",
      };
    },
    async deliver(payload, config, context) {
      const body = renderRestBodyTemplate(config.bodyTemplate, payload);
      const auth = await authHeader(config, client);
      const headers = buildHeaders(config, auth, context.idempotencyKey);
      const response = await client.request(config.url, {
        method: config.method,
        headers,
        body,
        timeoutMs: 10_000,
        maxResponseBytes: 64 * 1024,
        maxRedirects: 3,
      });
      if (!config.responseAssertion.expectedStatusCodes.includes(response.status)) {
        throwForHttpStatus(response.status);
      }
      if (config.responseAssertion.jsonPath) {
        assertResponsePath(response.body, config.responseAssertion.jsonPath);
      }
      return {
        status: "delivered",
        externalId: response.headers["x-request-id"],
        response: {
          status: response.status,
          contentType: response.headers["content-type"],
        },
        retryable: false,
      };
    },
  };
}

export const restConnector = createRestConnector();
