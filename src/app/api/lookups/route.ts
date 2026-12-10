import { asc, and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { auditEvents, lookupEntries, lookupTables } from "@/db/schema";
import { withTenant } from "@/db";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const adminRoles = ["owner", "admin"] as const;
const nameSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();
const MAX_LOOKUP_TABLES_PER_TENANT = 100;

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export async function GET() {
  try {
    const actor = await requireRole(...memberRoles);
    const tables = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: lookupTables.id,
        name: lookupTables.name,
        createdAt: lookupTables.createdAt,
        updatedAt: lookupTables.updatedAt,
        entryCount: count(lookupEntries.id),
      }).from(lookupTables)
        .leftJoin(lookupEntries, and(
          eq(lookupEntries.lookupTableId, lookupTables.id),
          eq(lookupEntries.tenantId, lookupTables.tenantId),
        ))
        .where(eq(lookupTables.tenantId, actor.tenantId))
        .groupBy(lookupTables.id)
        .orderBy(asc(lookupTables.name)),
    );
    return Response.json(tables);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to list lookup tables.", error);
    return Response.json({ error: "Unable to load lookup tables." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...adminRoles);
    const body = await request.json().catch(() => undefined);
    const parsed = nameSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A lookup table name between 1 and 120 characters is required." }, { status: 400 });
    }

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [tableCount] = await tx.select({ total: count() }).from(lookupTables)
        .where(eq(lookupTables.tenantId, actor.tenantId));
      if ((tableCount?.total ?? 0) >= MAX_LOOKUP_TABLES_PER_TENANT) {
        return { state: "limit" as const };
      }

      const [table] = await tx.insert(lookupTables).values({
        tenantId: actor.tenantId,
        name: parsed.data.name,
      }).returning({
        id: lookupTables.id,
        name: lookupTables.name,
        createdAt: lookupTables.createdAt,
        updatedAt: lookupTables.updatedAt,
      });
      if (!table) throw new Error("Lookup table was not created.");
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "lookup_table.created",
        entityType: "lookup_table",
        entityId: table.id,
        payload: { name: table.name },
      });
      return { state: "created" as const, table };
    });

    if (result.state === "limit") {
      return Response.json({ error: "This workspace has reached its lookup table limit." }, { status: 409 });
    }
    return Response.json({ ...result.table, entryCount: 0 }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (isUniqueViolation(error)) {
      return Response.json({ error: "A lookup table with that name already exists." }, { status: 409 });
    }
    console.error("Unable to create lookup table.", error);
    return Response.json({ error: "Unable to create lookup table." }, { status: 500 });
  }
}
