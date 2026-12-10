import { describe, expect, it } from "vitest";
import { envSchema } from "../src/env";

describe("environment configuration", () => {
  it("accepts an empty configuration for static build tooling", () => {
    expect(envSchema.safeParse({}).success).toBe(true);
  });

  it("rejects partial OAuth, SMTP and object-storage configuration", () => {
    expect(envSchema.safeParse({ AUTH_GOOGLE_ID: "client-id" }).success).toBe(false);
    expect(envSchema.safeParse({ SMTP_HOST: "localhost" }).success).toBe(false);
    expect(envSchema.safeParse({ S3_ENDPOINT: "http://localhost:9000" }).success).toBe(false);
  });

  it("validates service URL formats and SMTP port bounds", () => {
    expect(envSchema.safeParse({ REDIS_URL: "not-a-url" }).success).toBe(false);
    expect(envSchema.safeParse({ SMTP_PORT: "70000" }).success).toBe(false);
    expect(envSchema.safeParse({ CLAMAV_PORT: "3310" }).success).toBe(false);
    expect(envSchema.safeParse({ CLAMAV_HOST: "localhost", CLAMAV_PORT: "3310" }).success).toBe(true);
  });
});
