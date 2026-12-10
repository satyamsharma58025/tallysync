import { and, asc, count, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { lookupEntries, lookupTables } from "@/db/schema";
import { LookupWorkspace } from "./workspace";

const lookupRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;

export const instant = false;

export default async function LookupTablesPage() {
  let actor;
  try {
    actor = await requireRole(...lookupRoles);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app/integrations");
    }
    throw error;
  }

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

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>INTEGRATION DATA</p><h1>Lookup tables</h1></div>
      </div>
      <LookupWorkspace canManage={actor.role === "owner" || actor.role === "admin"} initialTables={tables.map((table) => ({
        ...table,
        createdAt: table.createdAt.toISOString(),
        updatedAt: table.updatedAt.toISOString(),
      }))} />
    </main>
  );
}
