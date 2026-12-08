import { db } from "./index";
import { tenants } from "./schema";

async function seed() {
  const seedTenant = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Example workspace",
    slug: "example-workspace",
  };

  await db.insert(tenants).values(seedTenant).onConflictDoNothing();
  await db.$client.end();
}

await seed();
