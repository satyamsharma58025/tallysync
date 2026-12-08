import "dotenv/config";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { getDatabase } from "./index";
import * as schema from "./schema";
import { tenants, templates } from "./schema";
import { withTenant } from "./index";

const templateAssetSchema = z.object({
  key: z.string().min(1),
  version: z.number().int().positive(),
  schema: z.record(z.string(), z.unknown()),
  rules: z.array(z.unknown()),
});
const templateKeys = ["invoice", "receipt", "generic-table"] as const;

async function seed() {
  const db = getDatabase();
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error("DATABASE_ADMIN_URL is required to seed system templates.");
  const adminClient = postgres(adminUrl, { max: 1 });
  const adminDb = drizzle(adminClient, { schema });
  const seedTenant = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Example workspace",
    slug: "example-workspace",
  };

  try {
    await withTenant(seedTenant.id, async (tx) => {
      await tx.insert(tenants).values(seedTenant).onConflictDoNothing();
    });
    for (const key of templateKeys) {
      const source = await readFile(join(process.cwd(), "templates", key, "v1.json"), "utf8");
      const parsed = templateAssetSchema.parse(JSON.parse(source) as unknown);
      await adminDb.insert(templates).values({
        id: randomUUID(),
        tenantId: null,
        key: parsed.key,
        version: parsed.version,
        jsonSchema: parsed.schema,
        rules: parsed.rules,
        status: "active",
      }).onConflictDoNothing();
    }
  } finally {
    await adminClient.end();
    await db.$client.end();
  }
}

void seed().catch((error: unknown) => {
  console.error("Database seed failed.", error);
  process.exitCode = 1;
});
