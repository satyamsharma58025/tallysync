import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { withTenant } from "../src/db";
import { connections, folderWatches } from "../src/db/schema";
import { integrationSuite } from "./integration-suite";

const appUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;
const configured = Boolean(appUrl && adminUrl);
const owner = configured ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantA = randomUUID();
const tenantB = randomUUID();
const connectionA = randomUUID();
const connectionB = randomUUID();
const watchA = randomUUID();
const watchB = randomUUID();
const suffix = randomUUID();

integrationSuite("folder watch tenant row security", configured, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured.");
    await owner`insert into tenants (id, name, slug) values
      (${tenantA}, 'Watch tenant A', ${`watch-a-${suffix}`}),
      (${tenantB}, 'Watch tenant B', ${`watch-b-${suffix}`})`;
    await withTenant(tenantA, (tx) => tx.insert(connections).values({
      id: connectionA,
      tenantId: tenantA,
      connectorId: "google-drive-watch",
      name: "Tenant A Drive",
    }));
    await withTenant(tenantB, (tx) => tx.insert(connections).values({
      id: connectionB,
      tenantId: tenantB,
      connectorId: "onedrive-watch",
      name: "Tenant B OneDrive",
    }));
    await withTenant(tenantA, (tx) => tx.insert(folderWatches).values({
      id: watchA,
      tenantId: tenantA,
      connectionId: connectionA,
      provider: "google_drive",
      folderId: `drive-folder-a-${suffix}`,
      folderName: "Tenant A folder",
    }));
    await withTenant(tenantB, (tx) => tx.insert(folderWatches).values({
      id: watchB,
      tenantId: tenantB,
      connectionId: connectionB,
      provider: "onedrive",
      folderId: `onedrive-folder-b-${suffix}`,
      folderName: "Tenant B folder",
    }));
  });

  afterAll(async () => {
    if (owner) {
      await owner`delete from tenants where id in (${tenantA}, ${tenantB})`;
      await owner.end();
    }
  });

  it("isolates folder reads and mutations and forces row security", async () => {
    expect(await withTenant(tenantA, (tx) =>
      tx.select({ id: folderWatches.id }).from(folderWatches),
    )).toEqual([{ id: watchA }]);

    await withTenant(tenantA, async (tx) => {
      expect(await tx.update(folderWatches).set({ status: "paused" })
        .where(eq(folderWatches.id, watchB)).returning({ id: folderWatches.id })).toEqual([]);
      expect(await tx.delete(folderWatches).where(eq(folderWatches.id, watchB))
        .returning({ id: folderWatches.id })).toEqual([]);
    });

    expect(await withTenant(tenantB, (tx) =>
      tx.select({ id: folderWatches.id, status: folderWatches.status })
        .from(folderWatches).where(eq(folderWatches.id, watchB)),
    )).toEqual([{ id: watchB, status: "active" }]);
    const forced = await owner!`
      select relforcerowsecurity as forced
      from pg_class where oid = 'folder_watches'::regclass
    `;
    expect(forced).toEqual([{ forced: true }]);
  });
});
