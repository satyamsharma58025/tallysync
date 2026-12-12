import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { withTenant } from "@/db";
import { documents, templates } from "@/db/schema";
import { env } from "@/env";
import { ConnectorError } from "@/connectors/errors";
import {
  decryptConnectionSecrets,
  encryptConnectionSecrets,
} from "@/connectors/tenant-key-store";
import type { EncryptedSecret } from "@/connectors/secrets";
import { createWebhookSignature } from "@/connectors/webhook/index";
import { safeHttpClient } from "@/connectors/webhook/safe-http";
import type { ApiProcessingOptions } from "./processing-schema";
import {
  enqueueApiProcessingCallback,
  type ApiProcessingCallbackJobData,
} from "@/queue/api-processing-callback";

export { apiProcessingOptionsSchema } from "./processing-schema";

const encryptedCallbackSecretSchema = z.object({
  version: z.literal(1),
  algorithm: z.literal("aes-256-gcm"),
  iv: z.string(),
  tag: z.string(),
  ciphertext: z.string(),
}).strict();

export class ApiProcessingConfigurationError extends Error {
  constructor(message: string, public readonly status: 400 | 503) {
    super(message);
    this.name = "ApiProcessingConfigurationError";
  }
}

export interface ApiProcessingMetadata {
  template: string;
  templateVersion?: number;
  deliver: boolean;
  stage: "queued";
  callbackUrl?: string;
  encryptedCallbackSecret?: EncryptedSecret;
}

export type ApiProcessingStage =
  | "queued"
  | "selecting_template"
  | "classifying"
  | "extracting"
  | "needs_template"
  | "needs_review"
  | "delivering"
  | "delivery_queued"
  | "completed"
  | "failed";

export async function makeApiProcessingMetadata(
  tenantId: string,
  documentId: string,
  options: ApiProcessingOptions,
): Promise<ApiProcessingMetadata | undefined> {
  if (!options.template) return undefined;
  if (options.callbackSecret && !env.SECRET_MASTER_KEY) {
    throw new ApiProcessingConfigurationError("Callback encryption is not configured.", 503);
  }
  if (options.callbackUrl) {
    try {
      await safeHttpClient.validate(options.callbackUrl);
    } catch (error) {
      if (!(error instanceof ConnectorError)) throw error;
      throw new ApiProcessingConfigurationError(
        "Callback URL must resolve to a permitted public HTTPS destination.",
        400,
      );
    }
  }
  const encrypted = options.callbackSecret
    ? await encryptConnectionSecrets(tenantId, documentId, { callbackSecret: options.callbackSecret })
    : undefined;
  return {
    template: options.template,
    deliver: options.deliver,
    stage: "queued",
    ...(options.callbackUrl ? { callbackUrl: options.callbackUrl } : {}),
    ...(encrypted ? { encryptedCallbackSecret: encrypted.callbackSecret } : {}),
  };
}

export async function updateApiProcessingStage(
  tenantId: string,
  documentId: string,
  stage: ApiProcessingStage,
) {
  const metadata = sql`jsonb_set(${documents.metadata}, '{apiProcessing,stage}', to_jsonb(${stage}::text), true)`;
  await withTenant(tenantId, (tx) => tx.update(documents)
    .set(stage === "failed" ? { metadata, status: "failed" } : { metadata })
    .where(and(
      eq(documents.id, documentId),
      eq(documents.tenantId, tenantId),
    )));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function queueApiProcessingCallback(
  tenantId: string,
  documentId: string,
  event: "completed" | "failed" | "needs_template",
  details: { runId?: string; status: string },
) {
  const [document] = await withTenant(tenantId, (tx) =>
    tx.select({ metadata: documents.metadata })
      .from(documents)
      .where(and(eq(documents.id, documentId), eq(documents.tenantId, tenantId)))
      .limit(1),
  );
  if (!document || !isRecord(document.metadata) || !isRecord(document.metadata.apiProcessing)) return;
  const processing = document.metadata.apiProcessing;
  if (typeof processing.callbackUrl !== "string") return;
  const parsedSecret = encryptedCallbackSecretSchema.safeParse(processing.encryptedCallbackSecret);
  if (!parsedSecret.success) throw new Error("Stored API callback signing secret is invalid.");

  const callback: ApiProcessingCallbackJobData = {
    eventId: createHash("sha256")
      .update(`${tenantId}:${documentId}:${details.runId ?? "none"}:${event}`)
      .digest("hex"),
    event,
    documentId,
    tenantId,
    ...(details.runId ? { runId: details.runId } : {}),
    status: details.status,
  };
  try {
    await enqueueApiProcessingCallback(callback);
  } catch (error) {
    console.error(`Unable to enqueue public API callback for ${documentId}.`, error);
  }
}

export async function sendApiProcessingCallback(job: ApiProcessingCallbackJobData) {
  const [document] = await withTenant(job.tenantId, (tx) =>
    tx.select({ metadata: documents.metadata })
      .from(documents)
      .where(and(eq(documents.id, job.documentId), eq(documents.tenantId, job.tenantId)))
      .limit(1),
  );
  if (!document || !isRecord(document.metadata) || !isRecord(document.metadata.apiProcessing)) return;
  const processing = document.metadata.apiProcessing;
  if (typeof processing.callbackUrl !== "string") return;
  const parsedSecret = encryptedCallbackSecretSchema.safeParse(processing.encryptedCallbackSecret);
  if (!parsedSecret.success) throw new Error("Stored API callback signing secret is invalid.");
  const encryptedCallbackSecret: EncryptedSecret = parsedSecret.data;
  const secretMap = await decryptConnectionSecrets(job.tenantId, job.documentId, {
    callbackSecret: encryptedCallbackSecret,
  });
  const payload = {
    eventId: job.eventId,
    event: `document.${job.event}`,
    documentId: job.documentId,
    ...(job.runId ? { runId: job.runId } : {}),
    status: job.status,
    resultsUrl: `/api/v1/documents/${job.documentId}/results`,
  };
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const response = await safeHttpClient.request(processing.callbackUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tallysync-timestamp": timestamp,
      "x-tallysync-signature": `t=${timestamp},v1=${createWebhookSignature(body, secretMap.callbackSecret, timestamp)}`,
      "x-idempotency-key": payload.eventId,
    },
    body,
    timeoutMs: 10_000,
    maxResponseBytes: 64 * 1024,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Processing callback returned HTTP ${response.status}.`);
  }
}

export async function findApiProcessingTemplate(
  tenantId: string,
  requestedKey: string,
  requestedVersion?: number,
) {
  return withTenant(tenantId, async (tx) => {
    const candidates = await tx.select({
      id: templates.id,
      tenantId: templates.tenantId,
      key: templates.key,
      version: templates.version,
      status: templates.status,
      jsonSchema: templates.jsonSchema,
      rules: templates.rules,
    }).from(templates).where(and(
      or(isNull(templates.tenantId), eq(templates.tenantId, tenantId)),
      eq(templates.key, requestedKey),
      eq(templates.status, "active"),
      ...(requestedVersion === undefined ? [] : [eq(templates.version, requestedVersion)]),
    ));
    return candidates.sort((left, right) =>
      Number(right.tenantId === tenantId) - Number(left.tenantId === tenantId)
      || right.version - left.version,
    )[0];
  });
}
