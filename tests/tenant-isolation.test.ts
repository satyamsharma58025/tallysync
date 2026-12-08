import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDatabase, withTenant } from "../src/db";
import { documents, memberships } from "../src/db/schema";

const appUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;
const integration = Boolean(appUrl && adminUrl);
const owner = integration ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantA = randomUUID();
const tenantB = randomUUID();
const docA = randomUUID();
const docB = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const uniqueSuffix = randomUUID();
const db = integration ? getDatabase() : undefined;

describe.skipIf(!integration)("PostgreSQL tenant row security", () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured");
    await owner`insert into tenants (id, name, slug) values
      (${tenantA}, 'Tenant A', ${`test-a-${uniqueSuffix}`}),
      (${tenantB}, 'Tenant B', ${`test-b-${uniqueSuffix}`})`;
    await owner`insert into users (id, email, default_tenant_id) values
      (${userA}, ${`a-${uniqueSuffix}@example.test`}, ${tenantA}),
      (${userB}, ${`b-${uniqueSuffix}@example.test`}, ${tenantB})`;
    await owner`insert into memberships (user_id, tenant_id, role) values
      (${userA}, ${tenantA}, 'owner'),
      (${userB}, ${tenantB}, 'owner')`;
    await owner`insert into documents (id, tenant_id, name, status, storage_key, sha256) values
      (${docA}, ${tenantA}, ${`a-${uniqueSuffix}`}, 'uploaded', ${`a/${docA}`}, ${"a".repeat(64)}),
      (${docB}, ${tenantB}, ${`b-${uniqueSuffix}`}, 'uploaded', ${`b/${docB}`}, ${"b".repeat(64)})`;
  });

  afterAll(async () => {
    if (!owner) return;
    await owner`delete from documents where id in (${docA}, ${docB})`;
    await owner`delete from memberships where user_id in (${userA}, ${userB})`;
    await owner`delete from users where id in (${userA}, ${userB})`;
    await owner`delete from tenants where id in (${tenantA}, ${tenantB})`;
    await owner.end();
    await db?.$client.end();
  });

  it("hides another tenant's rows and prevents update/delete", async () => {
    await withTenant(tenantA, async (tx) => {
      expect(await tx.select().from(documents).where(eq(documents.id, docB))).toHaveLength(0);
      expect(await tx.select().from(memberships).where(eq(memberships.userId, userB))).toHaveLength(0);

      const updated = await tx.update(documents)
        .set({ name: "tampered" })
        .where(eq(documents.id, docB))
        .returning();
      const deleted = await tx.delete(documents).where(eq(documents.id, docB)).returning();

      expect(updated).toHaveLength(0);
      expect(deleted).toHaveLength(0);
    });

    const bStillExists = await withTenant(tenantB, (tx) =>
      tx.select().from(documents).where(eq(documents.id, docB)),
    );
    expect(bStillExists).toHaveLength(1);
    expect(bStillExists[0]?.name).toBe(`b-${uniqueSuffix}`);
  });

  it("applies tenant filters independently to both sides of joins", async () => {
    await withTenant(tenantA, async (tx) => {
      const visible = await tx.select({ documentId: documents.id, memberId: memberships.userId })
        .from(documents)
        .innerJoin(memberships, and(
          eq(memberships.tenantId, documents.tenantId),
          eq(memberships.userId, userB),
        ));
      expect(visible).toHaveLength(0);
    });
  });
});
