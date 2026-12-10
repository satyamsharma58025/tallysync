import { z } from "zod";
import { ConnectorError } from "./errors";

const headerRecordSchema = z.record(z.string(), z.string());
const reservedHeaders = new Set([
  "connection",
  "content-length",
  "host",
  "transfer-encoding",
]);
const sensitiveHeaderName = /(?:secret|password|token|authorization|api[-_]?key|credential)/i;

function validateHeader(name: string, value: string) {
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value)) {
    throw new ConnectorError("INVALID_MAPPING", "A configured request header is invalid.", false);
  }
  const normalizedName = name.toLowerCase();
  if (
    reservedHeaders.has(normalizedName)
    || normalizedName === "__proto__"
    || normalizedName === "prototype"
    || normalizedName === "constructor"
  ) {
    throw new ConnectorError("INVALID_MAPPING", "A configured request header is reserved.", false);
  }
}

export function parseSecretHeaders(value: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new ConnectorError("INVALID_MAPPING", "Secret request headers must be a JSON object.", false);
  }
  const result = headerRecordSchema.safeParse(parsed);
  if (!result.success) {
    throw new ConnectorError("INVALID_MAPPING", "Secret request headers must be a string-to-string JSON object.", false);
  }
  return result.data;
}

export function mergeConfiguredHeaders(
  publicHeaders: Record<string, string>,
  secretHeaders: Record<string, string>,
) {
  const result = new Map<string, string>();
  for (const name of Object.keys(publicHeaders)) {
    if (sensitiveHeaderName.test(name)) {
      throw new ConnectorError(
        "INVALID_MAPPING",
        "Sensitive header values must be saved in the encrypted secret-headers field.",
        false,
      );
    }
  }
  for (const [name, value] of [...Object.entries(publicHeaders), ...Object.entries(secretHeaders)]) {
    validateHeader(name, value);
    const normalizedName = name.toLowerCase();
    if (result.has(normalizedName)) {
      throw new ConnectorError("INVALID_MAPPING", "Configured request headers contain duplicate names.", false);
    }
    result.set(normalizedName, value);
  }
  return Object.fromEntries(result);
}

export function addConnectorHeader(headers: Record<string, string>, name: string, value: string) {
  validateHeader(name, value);
  const normalizedName = name.toLowerCase();
  if (Object.hasOwn(headers, normalizedName)) {
    throw new ConnectorError("INVALID_MAPPING", `The ${name} header is controlled by the connector.`, false);
  }
  headers[normalizedName] = value;
}
