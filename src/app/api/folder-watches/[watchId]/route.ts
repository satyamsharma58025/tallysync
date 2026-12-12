import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { auditEvents, connections, folderWatches } from "@/db/schema";
import {
  scheduleFolderWatchPolling,
  unscheduleFolderWatchPolling,
} from "@/queue/folder-watch";

type RouteContext = { params: Promise<{ watchId: string }> };
const updateSchema = z.object({ status: z.enum(["active", "paused"]) }).strict();

export async function GET(request: Request, { params }: RouteContext) {
  const requestUrl = new URL(request.url);
  if (requestUrl.search) return Response.json({ error: "Query parameters are not supported." }, { status: 400 });
  try {
    const actor = await requireRole("owner", "admin");
    const { watchId } = await params;
    if (!z.uuid().safeParse(watchId).success) return Response.json({ error: "Folder watch not found." }, { status: 404 });
    const [watch] = await withTenant(actor.tenantId, (tx) =>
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
      }).from(folderWatches).where(and(
        eq(folderWatches.id, watchId),
        eq(folderWatches.tenantId, actor.tenantId),
      )).limit(1),
    );
    return watch
      ? Response.json({ watch })
      : Response.json({ error: "Folder watch not found." }, { status: 404 });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Unable to load folder watch.", error);
    return Response.json({ error: "Unable to load folder watch." }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    const { watchId } = await params;
    if (!z.uuid().safeParse(watchId).success) return Response.json({ error: "Folder watch not found." }, { status: 404 });
    const parsed = updateSchema.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) return Response.json({ error: "Choose active or paused status." }, { status: 400 });
    const result = await withTenant(actor.tenantId, async (tx) => {
      const [watch] = await tx.select({
        id: folderWatches.id,
        status: folderWatches.status,
      }).from(folderWatches).where(and(
        eq(folderWatches.id, watchId),
        eq(folderWatches.tenantId, actor.tenantId),
      )).for("update");
      if (!watch) return { error: "not_found" as const };
      if (watch.status === "disconnected") {
        return { error: "disconnected" as const };
      }
      if (parsed.data.status === "active" && watch.status === "reauthorization_required") {
        return { error: "reauthorization_required" as const };
      }
      const [updated] = await tx.update(folderWatches).set({
        status: parsed.data.status,
        updatedAt: new Date(),
      }).where(eq(folderWatches.id, watchId)).returning({
        id: folderWatches.id,
        status: folderWatches.status,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: parsed.data.status === "paused" ? "folder_watch.paused" : "folder_watch.resumed",
        entityType: "folder_watch",
        entityId: watchId,
      });
      const [activeWatch] = await tx.select({ id: folderWatches.id }).from(folderWatches).where(and(
        eq(folderWatches.tenantId, actor.tenantId),
        eq(folderWatches.status, "active"),
      )).limit(1);
      return { watch: updated, hasActiveWatch: Boolean(activeWatch) };
    });
    if ("error" in result) {
      if (result.error === "not_found") return Response.json({ error: "Folder watch not found." }, { status: 404 });
      return Response.json({ error: "Reconnect this provider before resuming the folder watch." }, { status: 409 });
    }
    if (parsed.data.status === "active") await scheduleFolderWatchPolling(actor.tenantId);
    else if (!result.hasActiveWatch) await unscheduleFolderWatchPolling(actor.tenantId);
    return Response.json({ watch: result.watch });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Unable to update folder watch.", error);
    return Response.json({ error: "Unable to update folder watch." }, { status: 500 });
  }
}

export async function DELETE(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    const { watchId } = await params;
    if (!z.uuid().safeParse(watchId).success) return Response.json({ error: "Folder watch not found." }, { status: 404 });
    const disconnected = await withTenant(actor.tenantId, async (tx) => {
      const [watch] = await tx.select({
        id: folderWatches.id,
        connectionId: folderWatches.connectionId,
        provider: folderWatches.provider,
      }).from(folderWatches).where(and(
        eq(folderWatches.id, watchId),
        eq(folderWatches.tenantId, actor.tenantId),
      )).for("update");
      if (!watch) return false;
      await tx.update(folderWatches).set({
        status: "disconnected",
        lastErrorCode: null,
        lastErrorAt: null,
        updatedAt: new Date(),
      }).where(eq(folderWatches.id, watchId));
      const [otherWatch] = await tx.select({ id: folderWatches.id }).from(folderWatches).where(and(
        eq(folderWatches.tenantId, actor.tenantId),
        eq(folderWatches.connectionId, watch.connectionId),
        ne(folderWatches.id, watchId),
        ne(folderWatches.status, "disconnected"),
      )).limit(1);
      if (!otherWatch) {
        await tx.update(connections).set({
          status: "disabled",
          encryptedSecrets: {},
        }).where(and(
          eq(connections.id, watch.connectionId),
          eq(connections.tenantId, actor.tenantId),
        ));
      }
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "folder_watch.disconnected",
        entityType: "folder_watch",
        entityId: watchId,
        payload: { provider: watch.provider },
      });
      const [activeWatch] = await tx.select({ id: folderWatches.id }).from(folderWatches).where(and(
        eq(folderWatches.tenantId, actor.tenantId),
        eq(folderWatches.status, "active"),
      )).limit(1);
      return { hasActiveWatch: Boolean(activeWatch) };
    });
    if (!disconnected) return Response.json({ error: "Folder watch not found." }, { status: 404 });
    if (!disconnected.hasActiveWatch) await unscheduleFolderWatchPolling(actor.tenantId);
    return Response.json({ disconnected: true });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Unable to disconnect folder watch.", error);
    return Response.json({ error: "Unable to disconnect folder watch." }, { status: 500 });
  }
}
