import { connectorConfigJsonSchema } from "./types";
import type { Connector } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ConnectorConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectorConfigError";
  }
}

export function splitConnectorSecrets<T extends Record<string, unknown>>(
  connector: Connector<T>,
  config: T,
) {
  const headers = config.headers;
  if (isRecord(headers) && Object.keys(headers).some((name) =>
    /authorization|api[-_]?key|token|secret|password|credential/i.test(name))) {
    throw new ConnectorConfigError(
      "Sensitive HTTP headers must be entered in the connector's secret headers field.",
    );
  }
  const jsonSchema = connectorConfigJsonSchema(connector);
  const properties = isRecord(jsonSchema.properties) ? jsonSchema.properties : {};
  const secretFields = new Set(Object.entries(properties)
    .filter(([, property]) => isRecord(property) && property.writeOnly === true)
    .map(([key]) => key));
  const publicConfig: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(config)) {
    if (secretFields.has(key)) {
      if (typeof value !== "string") {
        throw new ConnectorConfigError("Connector secret fields must be text values.");
      }
      if (value) secrets[key] = value;
    } else {
      publicConfig[key] = value;
    }
  }
  return { publicConfig, secrets };
}
