import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { integrationSuite } from "../integration-suite";
import { withTenant } from "../../src/db";
import { auditEvents, connections, emailInboxes } from "../../src/db/schema";
import {
  decryptConnectionSecrets,
  encryptConnectionSecrets,
  getTenantDataKey,
  rotateTenantDataKey,
} from "../../src/connectors/tenant-key-store";
import { eq } from "drizzle-orm";

vi.mock("server-only", () => ({}));

const adminUrl = process.env.DATABASE_ADMIN_URL;
const integration = Boolean(process.env.DATABASE_URL && adminUrl && process.env.SECRET_MASTER_KEY);
const owner = integration ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantId = randomUUID();
const connectionId = randomUUID();
const emailInboxId = randomUUID();

integrationSuite("tenant connector data-key rotation", integration, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured.");
    await owner`insert into tenants (id, name, slug)
      values (${tenantId}, 'Key rotation test', ${`key-rotation-${tenantId}`})`;
    await withTenant(tenantId, (tx) => tx.insert(connections).values({
      id: connectionId,
      tenantId,
      connectorId: "test",
      name: "Key rotation test connection",
    }));
    const encryptedCredentials = await encryptConnectionSecrets(tenantId, emailInboxId, {
      host: "imap.example.test",
      password: "test-imap-password",
    });
    await withTenant(tenantId, (tx) => tx.insert(emailInboxes).values({
      id: emailInboxId,
      tenantId,
      address: `rotation-${tenantId}@example.test`,
      provider: "imap",
      encryptedCredentials,
    }));
  });

  afterAll(async () => {
    if (!owner) return;
    await owner`delete from tenants where id = ${tenantId}`;
    await owner.end();
  });

  it("encrypts connection credentials and re-encrypts them under a rotated tenant key", async () => {
    const originalKey = await getTenantDataKey(tenantId);
    const encryptedSecrets = await encryptConnectionSecrets(tenantId, connectionId, {
      apiKey: "test-credential-123",
    });
    expect(JSON.stringify(encryptedSecrets)).not.toContain("test-credential-123");
    await withTenant(tenantId, (tx) => tx.update(connections)
      .set({ encryptedSecrets })
      .where(eq(connections.id, connectionId)));
    await expect(decryptConnectionSecrets(tenantId, connectionId, encryptedSecrets))
      .resolves.toEqual({ apiKey: "test-credential-123" });

    await expect(rotateTenantDataKey(tenantId)).resolves.toEqual({
      version: 2,
      connectionCount: 1,
      emailInboxCount: 1,
    });
    const rotatedKey = await getTenantDataKey(tenantId);
    expect(rotatedKey).not.toEqual(originalKey);
    const [connection] = await withTenant(tenantId, (tx) =>
      tx.select({ encryptedSecrets: connections.encryptedSecrets })
        .from(connections)
        .where(eq(connections.id, connectionId)),
    );
    expect(connection).toBeDefined();
    await expect(decryptConnectionSecrets(
      tenantId,
      connectionId,
      connection!.encryptedSecrets,
    )).resolves.toEqual({ apiKey: "test-credential-123" });
    const [emailInbox] = await withTenant(tenantId, (tx) =>
      tx.select({ encryptedCredentials: emailInboxes.encryptedCredentials })
        .from(emailInboxes)
        .where(eq(emailInboxes.id, emailInboxId)),
    );
    expect(emailInbox).toBeDefined();
    await expect(decryptConnectionSecrets(
      tenantId,
      emailInboxId,
      emailInbox!.encryptedCredentials,
    )).resolves.toEqual({
      host: "imap.example.test",
      password: "test-imap-password",
    });

    const audit = await withTenant(tenantId, (tx) =>
      tx.select().from(auditEvents).where(eq(auditEvents.action, "connector.secrets.rotated")),
    );
    expect(audit).toHaveLength(1);
  });
});
