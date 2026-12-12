import "dotenv/config";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getDatabase } from "./index";
import * as schema from "./schema";
import { tenants, templates } from "./schema";
import { withTenant } from "./index";
import { templateFormatSchema } from "../templates/template-format";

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
    const templateDirectory = join(process.cwd(), "templates");
    const templateEntries = await readdir(templateDirectory, { withFileTypes: true });
    for (const entry of templateEntries.filter((candidate) => candidate.isDirectory())) {
      const key = entry.name;
      const source = await readFile(join(process.cwd(), "templates", key, "template.json"), "utf8");
      const parsed = templateFormatSchema.parse(JSON.parse(source) as unknown);
      await adminDb.insert(templates).values({
        id: randomUUID(),
        tenantId: null,
        key: parsed.key,
        version: parsed.version,
        jsonSchema: parsed.schema,
        rules: parsed.validationRules,
        status: "active",
      }).onConflictDoNothing();
      await adminDb.update(templates)
        .set({ sourceTemplateVersion: parsed.version })
        .where(and(
          isNotNull(templates.tenantId),
          eq(templates.key, parsed.key),
          isNull(templates.sourceTemplateVersion),
          eq(templates.jsonSchema, parsed.schema),
          eq(templates.rules, parsed.validationRules),
        ));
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
