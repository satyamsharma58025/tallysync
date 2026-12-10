import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  AesMasterKeyProvider,
  decryptSecret,
  decryptSecrets,
  encryptSecret,
  encryptSecrets,
  maskSecrets,
  redactSecrets,
} from "../../src/connectors/secrets";

describe("connector credential encryption", () => {
  it("wraps a per-tenant data key and encrypts secrets with authenticated context", () => {
    const masterKey = randomBytes(32);
    const tenantKey = randomBytes(32);
    const provider = new AesMasterKeyProvider(masterKey);
    const wrapped = provider.wrapKey(tenantKey);
    expect(provider.unwrapKey(wrapped)).toEqual(tenantKey);

    const encrypted = encryptSecret("top-secret", tenantKey, "tenant-a", "connection-1", "apiKey");
    expect(JSON.stringify(encrypted)).not.toContain("top-secret");
    expect(decryptSecret(encrypted, tenantKey, "tenant-a", "connection-1", "apiKey"))
      .toBe("top-secret");
    expect(() => decryptSecret(encrypted, tenantKey, "tenant-b", "connection-1", "apiKey"))
      .toThrow();
    expect(() => new AesMasterKeyProvider(Buffer.from("short")))
      .toThrow("The secret master key must contain at least 32 bytes.");
  });

  it("encrypts named fields, masks returned values and redacts log snapshots", () => {
    const key = randomBytes(32);
    const encrypted = encryptSecrets(
      { apiKey: "api-secret", password: "p@ss", username: "basic-user", endpoint: "https://example.test" },
      key,
      "tenant-1",
      "connection-1",
    );
    expect(decryptSecrets(encrypted, key, "tenant-1", "connection-1")).toEqual({
      apiKey: "api-secret",
      password: "p@ss",
      username: "basic-user",
      endpoint: "https://example.test",
    });
    expect(maskSecrets({ apiKey: "api-secret", password: "p@ss", username: "basic-user" })).toEqual({
      apiKey: "********",
      password: "********",
      username: "********",
    });
    expect(redactSecrets({
      headers: [{ authorization: "Bearer token", "X-API-Key": "secret", "content-type": "application/json" }],
      body: { access_token: "token", account: "safe" },
    })).toEqual({
      headers: [{ authorization: "[REDACTED]", "X-API-Key": "[REDACTED]", "content-type": "application/json" }],
      body: { access_token: "[REDACTED]", account: "safe" },
    });
  });
});
