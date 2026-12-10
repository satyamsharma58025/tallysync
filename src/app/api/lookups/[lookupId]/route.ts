import { asc, and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { lookupEntries, lookupTables } from "@/db/schema";
import { withTenant } from "@/db";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const MAX_RETURNED_ENTRIES = 10_000;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ lookupId: string }> },
) {
  try {
    const actor = await requireRole(...memberRoles);
    const { lookupId } = await params;
    if (!z.uuid().safeParse(lookupId).success) {
      return Response.json({ error: "Lookup table not found." }, { status: 404 });
    }

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [table] = await tx.select({
        id: lookupTables.id,
        name: lookupTables.name,
        updatedAt: lookupTables.updatedAt,
      }).from(lookupTables)
        .where(and(
          eq(lookupTables.id, lookupId),
          eq(lookupTables.tenantId, actor.tenantId),
        ))
        .limit(1);
      if (!table) return null;

      const entries = await tx.select({
        key: lookupEntries.key,
        value: lookupEntries.value,
      }).from(lookupEntries)
        .where(and(
          eq(lookupEntries.tenantId, actor.tenantId),
          eq(lookupEntries.lookupTableId, lookupId),
        ))
        .orderBy(asc(lookupEntries.key))
        .limit(MAX_RETURNED_ENTRIES + 1);
      if (entries.length > MAX_RETURNED_ENTRIES) {
        throw new Error("Lookup table exceeds the supported entry limit.");
      }
      return { ...table, entries };
    });
    if (!result) return Response.json({ error: "Lookup table not found." }, { status: 404 });
    return Response.json(result);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to load lookup table.", error);
    return Response.json({ error: "Unable to load lookup table." }, { status: 500 });
  }
}
