import { describe, expect, it } from "vitest";
import {
  apiProcessingOptionsSchema,
  parseApiUploadBody,
  parseMultipartApiProcessingOptions,
} from "../src/api-keys/processing-schema";

describe("public API processing options", () => {
  it("requires a template request for delivery and requires callback credentials as a pair", () => {
    expect(apiProcessingOptionsSchema.safeParse({ deliver: true }).success).toBe(false);
    expect(apiProcessingOptionsSchema.safeParse({
      template: "invoice",
      callbackUrl: "https://hooks.example.test/complete",
    }).success).toBe(false);
    expect(apiProcessingOptionsSchema.safeParse({
      template: "invoice",
      callbackUrl: "http://hooks.example.test/complete",
      callbackSecret: "a".repeat(32),
    }).success).toBe(false);
  });

  it("accepts auto classification with signed HTTPS callbacks", () => {
    const parsed = apiProcessingOptionsSchema.safeParse({
      template: "auto",
      deliver: true,
      callbackUrl: "https://hooks.example.test/complete",
      callbackSecret: "a".repeat(32),
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.deliver).toBe(true);
  });

  it("rejects malformed multipart booleans instead of treating them as false", () => {
    const form = new FormData();
    form.set("template", "auto");
    form.set("deliver", "sometimes");
    expect(parseMultipartApiProcessingOptions(form).success).toBe(false);
  });

  it("validates processing parameters alongside presigned file metadata", () => {
    const parsed = parseApiUploadBody({
      name: "invoice.pdf",
      contentType: "application/pdf",
      size: 12,
      sha256: "a".repeat(64),
      template: "auto",
      deliver: true,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.template).toBe("auto");
      expect(parsed.data.deliver).toBe(true);
    }
  });
});
