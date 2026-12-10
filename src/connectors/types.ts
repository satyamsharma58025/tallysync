import { z } from "zod";

export type ConnectorAuthType = "none" | "apiKey" | "oauth2" | "basic" | "bridge";

export interface DeliveryContext {
  idempotencyKey: string;
  tenantId: string;
  attempt: number;
}

export interface ConnectorTestResult {
  status: "ok" | "error";
  message?: string;
  details?: unknown;
}

export interface ConnectorDryRunResult {
  supported: boolean;
  request?: unknown;
  response?: unknown;
  message?: string;
}

export interface ConnectorDeliveryResult {
  status: "delivered" | "failed";
  externalId?: string;
  response?: unknown;
  retryable: boolean;
}

export interface ConnectorRenderedOutput {
  body: string | Uint8Array<ArrayBuffer>;
  contentType: string;
  filename: string;
}

export interface Connector<
  TConfig extends Record<string, unknown> = Record<string, unknown>,
  TPayload = unknown,
> {
  id: string;
  name: string;
  category: string;
  authType: ConnectorAuthType;
  configSchema: z.ZodType<TConfig>;
  mappingTargetSchema?: z.ZodType;
  renderOutput?(payload: unknown, format: string): Promise<ConnectorRenderedOutput>;
  test(config: TConfig): Promise<ConnectorTestResult>;
  dryRun(payload: TPayload, config: TConfig): Promise<ConnectorDryRunResult>;
  deliver(
    payload: TPayload,
    config: TConfig,
    context: DeliveryContext,
  ): Promise<ConnectorDeliveryResult>;
}

export type ConnectorLoader = () => Promise<Connector>;

export interface ConnectorPlugin {
  id: string;
  load: ConnectorLoader;
}

export function connectorConfigJsonSchema(connector: Connector) {
  return z.toJSONSchema(connector.configSchema);
}
