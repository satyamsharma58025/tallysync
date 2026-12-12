import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { withApiKeyLookup, withTenant } from "../src/db";
import { apiKeys, tenants } from "../src/db/schema";
import { integrationSuite } from "./integration-suite";

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appUrl = process.env.DATABASE_URL;
const integration = Boolean(adminUrl && appUrl);
const owner = integration ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantA = randomUUID();
const tenantB = randomUUID();
const keyA = randomUUID();
const keyB = randomUUID();
const hashA = randomUUID().replaceAll("-", "").padEnd(64, "a");
const hashB = randomUUID().replaceAll("-", "").padEnd(64, "b");
const suffix = randomUUID();

integrationSuite("API key row-level isolation", integration, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured.");
    await owner`insert into tenants (id, name, slug) values
      (${tenantA}, 'API key tenant A', ${`api-key-a-${suffix}`}),
      (${tenantB}, 'API key tenant B', ${`api-key-b-${suffix}`})`;
    await withTenant(tenantA, (tx) => tx.insert(apiKeys).values({
      id: keyA,
      tenantId: tenantA,
      name: "Tenant A key",
      prefix: "ts_live_tenant_a",
      tokenHash: hashA,
      scopes: ["documents:read"],
    }));
    await withTenant(tenantB, (tx) => tx.insert(apiKeys).values({
      id: keyB,
      tenantId: tenantB,
      name: "Tenant B key",
      prefix: "ts_live_tenant_b",
      tokenHash: hashB,
      scopes: ["documents:read"],
    }));
  });

  afterAll(async () => {
    if (owner) {
      await owner`delete from tenants where id in (${tenantA}, ${tenantB})`;
      await owner.end();
    }
  });

  it("isolates joins, reads, updates and deletes while permitting exact hash lookup", async () => {
    const visible = await withTenant(tenantA, (tx) =>
      tx.select({ id: apiKeys.id, tenantName: tenants.name })
        .from(apiKeys).innerJoin(tenants, eq(tenants.id, apiKeys.tenantId))
        .where(and(eq(apiKeys.tenantId, tenantA))),
    );
    expect(visible).toEqual([{ id: keyA, tenantName: "API key tenant A" }]);

    await withTenant(tenantA, async (tx) => {
      expect(await tx.update(apiKeys).set({ name: "cross-tenant update" })
        .where(eq(apiKeys.id, keyB)).returning({ id: apiKeys.id })).toEqual([]);
      expect(await tx.delete(apiKeys).where(eq(apiKeys.id, keyB))
        .returning({ id: apiKeys.id })).toEqual([]);
    });
    expect(await withTenant(tenantB, (tx) =>
      tx.select({ id: apiKeys.id, name: apiKeys.name }).from(apiKeys)
        .where(eq(apiKeys.id, keyB)),
    )).toEqual([{ id: keyB, name: "Tenant B key" }]);

    expect(await withApiKeyLookup(hashB, (tx) =>
      tx.select({ id: apiKeys.id, tenantId: apiKeys.tenantId }).from(apiKeys),
    )).toEqual([{ id: keyB, tenantId: tenantB }]);
    const [forced] = await owner!`
      select relforcerowsecurity as forced
      from pg_class where oid = 'api_keys'::regclass
    `;
    expect(forced?.forced).toBe(true);
  });
});
