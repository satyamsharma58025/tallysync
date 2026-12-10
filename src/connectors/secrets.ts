import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

export interface WrappedDataKey {
  algorithm: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface EncryptedSecret {
  version: 1;
  algorithm: "aes-256-gcm";
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface KeyEncryptionProvider {
  wrapKey(key: Uint8Array): WrappedDataKey;
  unwrapKey(envelope: WrappedDataKey): Buffer;
}

export class AesMasterKeyProvider implements KeyEncryptionProvider {
  private readonly masterKey: Buffer;

  constructor(masterKey: Uint8Array) {
    if (masterKey.byteLength < 32) {
      throw new Error("The secret master key must contain at least 32 bytes.");
    }
    this.masterKey = createHash("sha256").update(masterKey).digest();
  }

  wrapKey(key: Uint8Array): WrappedDataKey {
    if (key.byteLength !== 32) throw new Error("Tenant data keys must be 256 bits.");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.masterKey, iv);
    const ciphertext = Buffer.concat([cipher.update(key), cipher.final()]);
    return {
      algorithm: "aes-256-gcm",
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
  }

  unwrapKey(envelope: WrappedDataKey): Buffer {
    if (envelope.algorithm !== "aes-256-gcm") throw new Error("Unsupported wrapped-key algorithm.");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.masterKey,
      Buffer.from(envelope.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
    const key = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]);
    if (key.byteLength !== 32) throw new Error("Unwrapped tenant data key has an invalid length.");
    return key;
  }
}

function secretAad(tenantId: string, connectionId: string, name: string) {
  return Buffer.from(`tallysync:connector-secret:v1:${tenantId}:${connectionId}:${name}`);
}

export function encryptSecret(
  value: string,
  dataKey: Uint8Array,
  tenantId: string,
  connectionId: string,
  name: string,
): EncryptedSecret {
  if (dataKey.byteLength !== 32) throw new Error("Tenant data keys must be 256 bits.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
  cipher.setAAD(secretAad(tenantId, connectionId, name));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return {
    version: 1,
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptSecret(
  envelope: EncryptedSecret,
  dataKey: Uint8Array,
  tenantId: string,
  connectionId: string,
  name: string,
): string {
  if (envelope.version !== 1 || envelope.algorithm !== "aes-256-gcm") {
    throw new Error("Unsupported connector secret envelope.");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    dataKey,
    Buffer.from(envelope.iv, "base64"),
  );
  decipher.setAAD(secretAad(tenantId, connectionId, name));
  decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(envelope.ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export function encryptSecrets(
  values: Record<string, string>,
  dataKey: Uint8Array,
  tenantId: string,
  connectionId: string,
): Record<string, EncryptedSecret> {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [
    name,
    encryptSecret(value, dataKey, tenantId, connectionId, name),
  ]));
}

export function decryptSecrets(
  values: Record<string, EncryptedSecret>,
  dataKey: Uint8Array,
  tenantId: string,
  connectionId: string,
): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([name, envelope]) => [
    name,
    decryptSecret(envelope, dataKey, tenantId, connectionId, name),
  ]));
}

const secretNamePattern = /(?:secret|password|token|authorization|api[-_]?key|client[-_]?secret|credential|private[-_]?key|username)/i;

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, child]) => [
    name,
    secretNamePattern.test(name) ? "[REDACTED]" : redactSecrets(child),
  ]));
}

export function redactSensitiveValues(value: unknown, secretValues: string[]): unknown {
  const secretSet = secretValues.filter(Boolean);
  const redactString = (text: string) => secretSet.reduce(
    (output, secret) => output.replaceAll(secret, "[REDACTED]"),
    text,
  );
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((child) => redactSensitiveValues(child, secretSet));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, child]) => [
    name,
    secretNamePattern.test(name)
      ? "[REDACTED]"
      : redactSensitiveValues(child, secretSet),
  ]));
}

export function maskSecrets(value: Record<string, string>) {
  return Object.fromEntries(Object.keys(value).map((name) => [name, "********"]));
}

export function newTenantDataKey() {
  return randomBytes(32);
}
