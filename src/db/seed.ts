import "dotenv/config";
import { getDatabase } from "./index";
import { tenants } from "./schema";
import { withTenant } from "./index";

async function seed() {
  const db = getDatabase();
  const seedTenant = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Example workspace",
    slug: "example-workspace",
  };

  try {
    await withTenant(seedTenant.id, async (tx) => {
      await tx.insert(tenants).values(seedTenant).onConflictDoNothing();
    });
  } finally {
    await db.$client.end();
  }
}

void seed().catch((error: unknown) => {
  console.error("Database seed failed.", error);
  process.exitCode = 1;
});
