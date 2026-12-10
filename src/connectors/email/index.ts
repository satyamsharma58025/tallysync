import { createHash } from "node:crypto";
import { createTransport } from "nodemailer";
import { z } from "zod";
import { ConnectorError } from "../errors";
import type { Connector } from "../types";
import { renderTextTemplate } from "../template";

const emailConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535).default(587),
  secure: z.boolean().default(false),
  username: z.string().optional().meta({ writeOnly: true }),
  password: z.string().optional().meta({ writeOnly: true }),
  from: z.email(),
  recipients: z.array(z.email()).min(1).max(50),
  subjectTemplate: z.string().min(1).max(255),
  textTemplate: z.string().min(1).max(100_000),
}).superRefine((config, context) => {
  if (Boolean(config.username) !== Boolean(config.password)) {
    context.addIssue({
      code: "custom",
      path: [config.username ? "password" : "username"],
      message: "SMTP username and password must be configured together.",
    });
  }
});

export type EmailConfig = z.infer<typeof emailConfigSchema>;

export interface EmailTransport {
  verify(): Promise<boolean>;
  sendMail(message: {
    from: string;
    to: string[];
    subject: string;
    text: string;
    messageId: string;
    headers: Record<string, string>;
  }): Promise<{ messageId?: string }>;
}

export type EmailTransportFactory = (config: EmailConfig) => EmailTransport;

const createSmtpTransport: EmailTransportFactory = (config) => createTransport({
  host: config.host,
  port: config.port,
  secure: config.secure,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 20_000,
  ...(config.username && config.password
    ? { auth: { user: config.username, pass: config.password } }
    : {}),
});

function normalizeSmtpError(error: unknown) {
  if (error instanceof ConnectorError) return error;
  const record = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const code = typeof record.code === "string" ? record.code : "";
  const responseCode = typeof record.responseCode === "number" ? record.responseCode : undefined;
  if (code === "EAUTH") {
    return new ConnectorError("AUTHENTICATION_FAILED", "The SMTP server rejected the configured credentials.", false);
  }
  if (code === "ETIMEDOUT" || code === "ESOCKET") {
    return new ConnectorError("NETWORK_TIMEOUT", "The SMTP server did not respond in time.", true);
  }
  if (responseCode !== undefined && responseCode >= 500) {
    return new ConnectorError("SERVICE_UNAVAILABLE", "The SMTP server reported a temporary failure.", true);
  }
  if (responseCode !== undefined && responseCode >= 400) {
    return new ConnectorError("DESTINATION_REJECTED", "The SMTP server rejected the email.", false);
  }
  return new ConnectorError("NETWORK_ERROR", "The SMTP server could not be reached.", true);
}

function renderMessage(config: EmailConfig, payload: unknown) {
  const subject = renderTextTemplate(config.subjectTemplate, payload);
  if (!subject.trim() || /[\r\n]/.test(subject)) {
    throw new ConnectorError("INVALID_MAPPING", "The rendered email subject is invalid.", false);
  }
  return {
    subject,
    text: renderTextTemplate(config.textTemplate, payload),
  };
}

function stableMessageId(tenantId: string, idempotencyKey: string) {
  const digest = createHash("sha256").update(`${tenantId}:${idempotencyKey}`).digest("hex");
  return `<${digest}@tallysync.local>`;
}

export function createEmailConnector(
  createTransporter: EmailTransportFactory = createSmtpTransport,
): Connector<EmailConfig> {
  return {
    id: "email",
    name: "Email",
    category: "email",
    authType: "basic",
    configSchema: emailConfigSchema,
    mappingTargetSchema: z.object({
      subject: z.string().optional(),
      text: z.string().optional(),
    }).passthrough(),
    async test(config) {
      try {
        const verified = await createTransporter(config).verify();
        if (!verified) {
          throw new ConnectorError("NETWORK_ERROR", "The SMTP server did not verify the connection.", true);
        }
        return { status: "ok", message: "SMTP connection and authentication verified." };
      } catch (error) {
        throw normalizeSmtpError(error);
      }
    },
    async dryRun(payload, config) {
      const { subject, text } = renderMessage(config, payload);
      return {
        supported: true,
        request: {
          from: config.from,
          to: config.recipients,
          subject,
          text,
          headers: { "X-Idempotency-Key": "[IDEMPOTENCY_KEY]" },
          attachments: [],
        },
        message: "Dry run renders the email without connecting to or sending through SMTP.",
      };
    },
    async deliver(payload, config, context) {
      const { subject, text } = renderMessage(config, payload);
      const messageId = stableMessageId(context.tenantId, context.idempotencyKey);
      try {
        const sent = await createTransporter(config).sendMail({
          from: config.from,
          to: config.recipients,
          subject,
          text,
          messageId,
          headers: { "X-Idempotency-Key": context.idempotencyKey },
        });
        return {
          status: "delivered",
          externalId: sent.messageId ?? messageId,
          response: { messageId: sent.messageId ?? messageId },
          retryable: false,
        };
      } catch (error) {
        throw normalizeSmtpError(error);
      }
    },
  };
}

export const emailConnector = createEmailConnector();
