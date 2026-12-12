import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";
import {
  createInboundEmailSignature,
  detectEmailAttachmentType,
  INBOUND_EMAIL_SIGNATURE_WINDOW_SECONDS,
  isAutomatedEmail,
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_TOTAL_ATTACHMENT_BYTES,
  MAX_INBOUND_EMAIL_BYTES,
  senderIsAllowed,
  verifyInboundEmailSignature,
} from "../src/ingestion/email-security";

describe("signed inbound email safeguards", () => {
  it("verifies timestamped HMAC signatures and rejects tampering or replay windows", () => {
    const secret = "local-test-webhook-secret-that-is-long-enough";
    const body = Buffer.from("synthetic message");
    const now = 1_800_000_000_000;
    const timestamp = String(Math.floor(now / 1000));
    const signature = createInboundEmailSignature(timestamp, body, secret);
    expect(verifyInboundEmailSignature(timestamp, signature, body, secret, now)).toBe(true);
    expect(verifyInboundEmailSignature(timestamp, signature, Buffer.from("tampered"), secret, now)).toBe(false);
    expect(verifyInboundEmailSignature(
      String(Number(timestamp) - INBOUND_EMAIL_SIGNATURE_WINDOW_SECONDS - 1),
      signature,
      body,
      secret,
      now,
    )).toBe(false);
    expect(verifyInboundEmailSignature(timestamp, "sha256=bad", body, secret, now)).toBe(false);
  });

  it("checks sender allow-lists case-insensitively and rejects automated mail loops", () => {
    expect(senderIsAllowed("Sender@Example.Test", ["sender@example.test"])).toBe(true);
    expect(senderIsAllowed("spoof@example.test", ["sender@example.test"])).toBe(false);
    expect(isAutomatedEmail(new Map([["auto-submitted", "auto-generated"]]), "sender@example.test")).toBe(true);
    expect(isAutomatedEmail(new Map([["x-tallysync-loop", "true"]]), "sender@example.test")).toBe(true);
    expect(isAutomatedEmail(new Map(), "sender@example.test", "sender@example.test")).toBe(true);
  });

  it("sniffs attachment content and rejects spoofed extensions and archives", () => {
    expect(detectEmailAttachmentType("invoice.pdf", Buffer.from("%PDF-1.7\nsynthetic")))
      .toBe("application/pdf");
    expect(detectEmailAttachmentType("invoice.csv", Buffer.from("vendor,total\nSynthetic,4.50")))
      .toBe("text/csv");
    expect(detectEmailAttachmentType("invoice.pdf", Buffer.from("vendor,total\nSynthetic,4.50")))
      .toBeUndefined();
    expect(detectEmailAttachmentType("nested.zip", Buffer.from("PK\u0003\u0004malicious archive")))
      .toBeUndefined();
  });

  it("parses a synthetic MIME attachment while applying explicit bounded limits", async () => {
    const raw = [
      "From: sender@example.test",
      "To: inbound@example.test",
      "Message-ID: <synthetic-1@example.test>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="boundary-1"',
      "",
      "--boundary-1",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Synthetic attachment test.",
      "--boundary-1",
      'Content-Type: application/pdf; name="sample.pdf"',
      'Content-Disposition: attachment; filename="sample.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.4\nsynthetic").toString("base64"),
      "--boundary-1--",
      "",
    ].join("\r\n");
    const parsed = await simpleParser(Buffer.from(raw));
    expect(parsed.from?.value[0]?.address).toBe("sender@example.test");
    expect(parsed.attachments).toHaveLength(1);
    expect(parsed.attachments[0]?.filename).toBe("sample.pdf");
    expect(MAX_INBOUND_EMAIL_BYTES).toBe(64 * 1024 * 1024);
    expect(MAX_EMAIL_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024);
    expect(MAX_EMAIL_TOTAL_ATTACHMENT_BYTES).toBe(50 * 1024 * 1024);
    expect(MAX_EMAIL_ATTACHMENTS).toBe(10);
  });

  it("does not accept an incomplete MIME message as a valid sender-bearing email", async () => {
    const parsed = await simpleParser(Buffer.from(
      "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=missing\r\n\r\n--wrong\r\n",
    ));
    expect(parsed.from?.value[0]?.address).toBeUndefined();
    expect(parsed.messageId).toBeUndefined();
  });
});
