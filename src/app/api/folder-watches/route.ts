import { desc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { folderWatches } from "@/db/schema";

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  if (requestUrl.search) return Response.json({ error: "Query parameters are not supported." }, { status: 400 });
  try {
    const actor = await requireRole("owner", "admin");
    const watches = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: folderWatches.id,
        provider: folderWatches.provider,
        folderId: folderWatches.folderId,
        folderName: folderWatches.folderName,
        templateKey: folderWatches.templateKey,
        templateVersion: folderWatches.templateVersion,
        status: folderWatches.status,
        lastPolledAt: folderWatches.lastPolledAt,
        lastErrorCode: folderWatches.lastErrorCode,
      }).from(folderWatches)
        .where(eq(folderWatches.tenantId, actor.tenantId))
        .orderBy(desc(folderWatches.createdAt)),
    );
    return Response.json({ watches });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Unable to list folder watches.", error);
    return Response.json({ error: "Unable to list folder watches." }, { status: 500 });
  }
}
