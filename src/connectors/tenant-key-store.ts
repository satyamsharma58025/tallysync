import "server-only";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { env } from "../env";
import { withTenant } from "../db";
import { auditEvents, connections, emailInboxes, tenantDataKeys } from "../db/schema";
import {
  AesMasterKeyProvider,
  decryptSecrets,
  encryptSecrets,
  newTenantDataKey,
  type EncryptedSecret,
} from "./secrets";

function masterKeyProvider() {
  if (!env.SECRET_MASTER_KEY) {
    throw new Error("SECRET_MASTER_KEY must be configured before connector credentials can be stored.");
  }
  return new AesMasterKeyProvider(Buffer.from(env.SECRET_MASTER_KEY, "utf8"));
}

export async function getTenantDataKey(tenantId: string): Promise<Buffer> {
  const provider = masterKeyProvider();
  const wrapped = await withTenant(tenantId, async (tx) => {
    const [existing] = await tx.select({ wrappedKey: tenantDataKeys.wrappedKey })
      .from(tenantDataKeys)
      .where(eq(tenantDataKeys.tenantId, tenantId))
      .limit(1);
    if (existing) return existing.wrappedKey;

    await tx.insert(tenantDataKeys).values({
      tenantId,
      wrappedKey: provider.wrapKey(newTenantDataKey()),
    }).onConflictDoNothing();
    const [created] = await tx.select({ wrappedKey: tenantDataKeys.wrappedKey })
      .from(tenantDataKeys)
      .where(eq(tenantDataKeys.tenantId, tenantId))
      .limit(1);
    if (!created) throw new Error("Unable to create tenant encryption key.");
    return created.wrappedKey;
  });
  return provider.unwrapKey(wrapped);
}

export async function encryptConnectionSecrets(
  tenantId: string,
  connectionId: string,
  secrets: Record<string, string>,
) {
  const key = await getTenantDataKey(tenantId);
  return encryptSecrets(secrets, key, tenantId, connectionId);
}

export async function decryptConnectionSecrets(
  tenantId: string,
  connectionId: string,
  secrets: Record<string, EncryptedSecret>,
) {
  const key = await getTenantDataKey(tenantId);
  return decryptSecrets(secrets, key, tenantId, connectionId);
}

export async function rotateTenantDataKey(tenantId: string) {
  const provider = masterKeyProvider();
  return withTenant(tenantId, async (tx) => {
    await tx.insert(tenantDataKeys).values({
      tenantId,
      wrappedKey: provider.wrapKey(newTenantDataKey()),
    }).onConflictDoNothing();
    const [current] = await tx.select()
      .from(tenantDataKeys)
      .where(eq(tenantDataKeys.tenantId, tenantId))
      .for("update");
    if (!current) throw new Error("Tenant encryption key is unavailable.");

    const oldDataKey = provider.unwrapKey(current.wrappedKey);
    const nextDataKey = randomBytes(32);
    const tenantConnections = await tx.select({
      id: connections.id,
      encryptedSecrets: connections.encryptedSecrets,
    }).from(connections).where(eq(connections.tenantId, tenantId));
    for (const connection of tenantConnections) {
      const currentSecrets = connection.encryptedSecrets as Record<string, EncryptedSecret>;
      if (Object.keys(currentSecrets).length === 0) continue;
      const plaintext = decryptSecrets(currentSecrets, oldDataKey, tenantId, connection.id);
      await tx.update(connections)
        .set({ encryptedSecrets: encryptSecrets(plaintext, nextDataKey, tenantId, connection.id) })
        .where(eq(connections.id, connection.id));
    }
    const tenantEmailInboxes = await tx.select({
      id: emailInboxes.id,
      encryptedCredentials: emailInboxes.encryptedCredentials,
    }).from(emailInboxes).where(eq(emailInboxes.tenantId, tenantId));
    for (const inbox of tenantEmailInboxes) {
      if (Object.keys(inbox.encryptedCredentials).length === 0) continue;
      const plaintext = decryptSecrets(inbox.encryptedCredentials, oldDataKey, tenantId, inbox.id);
      await tx.update(emailInboxes)
        .set({ encryptedCredentials: encryptSecrets(plaintext, nextDataKey, tenantId, inbox.id) })
        .where(eq(emailInboxes.id, inbox.id));
    }

    await tx.update(tenantDataKeys).set({
      wrappedKey: provider.wrapKey(nextDataKey),
      version: current.version + 1,
      updatedAt: new Date(),
    }).where(eq(tenantDataKeys.tenantId, tenantId));
    await tx.insert(auditEvents).values({
      tenantId,
      action: "connector.secrets.rotated",
      entityType: "tenant",
      entityId: tenantId,
      payload: {
        version: current.version + 1,
        connectionCount: tenantConnections.length,
        emailInboxCount: tenantEmailInboxes.length,
      },
    });
    return {
      version: current.version + 1,
      connectionCount: tenantConnections.length,
      emailInboxCount: tenantEmailInboxes.length,
    };
  });
}
