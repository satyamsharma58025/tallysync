import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { LookupCsvError, MAX_LOOKUP_CSV_BYTES, parseLookupCsv } from "@/connectors/lookup-csv";
import { auditEvents, lookupEntries, lookupTables } from "@/db/schema";
import { withTenant } from "@/db";

const adminRoles = ["owner", "admin"] as const;
const MAX_INSERT_BATCH = 250;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ lookupId: string }> },
) {
  try {
    const actor = await requireRole(...adminRoles);
    const { lookupId } = await params;
    if (!z.uuid().safeParse(lookupId).success) {
      return Response.json({ error: "Lookup table not found." }, { status: 404 });
    }

    const formData = await request.formData().catch(() => undefined);
    const file = formData?.get("file");
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".csv")) {
      return Response.json({ error: "Choose a CSV file to import." }, { status: 400 });
    }
    if (file.size === 0 || file.size > MAX_LOOKUP_CSV_BYTES) {
      return Response.json({ error: "CSV files must be between 1 byte and 2 MB." }, { status: 413 });
    }

    let contents: string;
    try {
      contents = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      return Response.json({ error: "The CSV must be valid UTF-8 text." }, { status: 400 });
    }
    let entries: ReturnType<typeof parseLookupCsv>;
    try {
      entries = parseLookupCsv(contents);
    } catch (error) {
      if (error instanceof LookupCsvError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [table] = await tx.select({ id: lookupTables.id })
        .from(lookupTables)
        .where(and(
          eq(lookupTables.id, lookupId),
          eq(lookupTables.tenantId, actor.tenantId),
        ))
        .for("update")
        .limit(1);
      if (!table) return { state: "not_found" as const };

      await tx.delete(lookupEntries).where(and(
        eq(lookupEntries.tenantId, actor.tenantId),
        eq(lookupEntries.lookupTableId, lookupId),
      ));
      for (let offset = 0; offset < entries.length; offset += MAX_INSERT_BATCH) {
        const batch = entries.slice(offset, offset + MAX_INSERT_BATCH);
        await tx.insert(lookupEntries).values(batch.map((entry) => ({
          tenantId: actor.tenantId,
          lookupTableId: lookupId,
          key: entry.key,
          value: entry.value,
        })));
      }
      await tx.update(lookupTables).set({ updatedAt: new Date() })
        .where(and(
          eq(lookupTables.id, lookupId),
          eq(lookupTables.tenantId, actor.tenantId),
        ));
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "lookup_table.imported",
        entityType: "lookup_table",
        entityId: lookupId,
        payload: { entryCount: entries.length },
      });
      return { state: "imported" as const };
    });

    if (result.state === "not_found") {
      return Response.json({ error: "Lookup table not found." }, { status: 404 });
    }
    return Response.json({ imported: entries.length });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to import lookup CSV.", error);
    return Response.json({ error: "Unable to import lookup CSV." }, { status: 500 });
  }
}
