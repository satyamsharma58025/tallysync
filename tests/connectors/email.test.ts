import { describe, expect, it, vi } from "vitest";
import { createEmailConnector, type EmailTransport } from "../../src/connectors/email";
import { connectorConfigJsonSchema } from "../../src/connectors/types";

function config(overrides: Record<string, unknown> = {}) {
  return createEmailConnector().configSchema.parse({
    host: "smtp.example.com",
    port: 587,
    from: "reports@example.com",
    recipients: ["finance@example.net"],
    subjectTemplate: "Invoice {{fields.invoiceNumber}}",
    textTemplate: "Total: {{fields.total}} USD",
    ...overrides,
  });
}

function transport(overrides: Partial<EmailTransport> = {}): EmailTransport {
  return {
    verify: async () => true,
    sendMail: async () => ({ messageId: "<smtp-message@example.com>" }),
    ...overrides,
  };
}

const payload = {
  fields: {
    invoiceNumber: "INV-104",
    total: 128.5,
  },
};

describe("email connector", () => {
  it("renders a dry-run email without opening an SMTP connection", async () => {
    const createTransporter = vi.fn(() => transport());
    const connector = createEmailConnector(createTransporter);
    const preview = await connector.dryRun(payload, config());

    expect(preview).toMatchObject({
      supported: true,
      request: {
        from: "reports@example.com",
        to: ["finance@example.net"],
        subject: "Invoice INV-104",
        text: "Total: 128.5 USD",
        attachments: [],
      },
    });
    expect(createTransporter).not.toHaveBeenCalled();
  });

  it("sends a stable-idempotency email and returns no message body", async () => {
    const sentMessages: Array<Parameters<EmailTransport["sendMail"]>[0]> = [];
    const sendMail = vi.fn(async (message: Parameters<EmailTransport["sendMail"]>[0]) => {
      sentMessages.push(message);
      return { messageId: "<accepted@example.com>" };
    });
    const verify = vi.fn(async () => true);
    const connector = createEmailConnector(() => transport({ verify, sendMail }));
    const context = {
      tenantId: "tenant-1",
      idempotencyKey: "delivery-1",
      attempt: 1,
    };
    const first = await connector.deliver(payload, config({
      username: "smtp-user",
      password: "smtp-password",
    }), context);
    const second = await connector.deliver(payload, config({
      username: "smtp-user",
      password: "smtp-password",
    }), context);

    expect(first).toMatchObject({
      status: "delivered",
      externalId: "<accepted@example.com>",
    });
    expect(first.response).not.toHaveProperty("text");
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sentMessages[0]).toMatchObject({
      to: ["finance@example.net"],
      headers: { "X-Idempotency-Key": "delivery-1" },
    });
    expect(sentMessages[0]?.messageId).toMatch(/^<[\da-f]{64}@tallysync\.local>$/);
    expect(sentMessages[0]?.messageId).toBe(sentMessages[1]?.messageId);
    expect(second.externalId).toBe(first.externalId);
  });

  it("tests SMTP connectivity and maps authentication failures to safe errors", async () => {
    const verify = vi.fn(async () => true);
    const connector = createEmailConnector(() => transport({ verify }));
    expect((await connector.test(config())).status).toBe("ok");
    expect(verify).toHaveBeenCalledOnce();

    const authFailure = Object.assign(new Error("credential detail"), { code: "EAUTH" });
    const rejectingConnector = createEmailConnector(() => transport({
      sendMail: async () => {
        throw authFailure;
      },
    }));
    await expect(rejectingConnector.deliver(payload, config(), {
      tenantId: "tenant-1",
      idempotencyKey: "delivery-2",
      attempt: 1,
    })).rejects.toMatchObject({
      code: "AUTHENTICATION_FAILED",
      message: "The SMTP server rejected the configured credentials.",
      retryable: false,
    });
  });

  it("requires SMTP username and password together and marks credentials write-only", () => {
    expect(() => config({ username: "smtp-user" })).toThrow();
    const schema = connectorConfigJsonSchema(createEmailConnector());
    expect(schema).toMatchObject({
      properties: {
        username: { writeOnly: true },
        password: { writeOnly: true },
      },
    });
  });
});
