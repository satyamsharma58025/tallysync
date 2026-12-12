import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { encryptConnectionSecrets } from "@/connectors/tenant-key-store";
import { withTenant } from "@/db";
import { auditEvents, connections, folderWatches } from "@/db/schema";
import { exchangeFolderWatchAuthorizationCode, type FolderWatchProvider } from "@/folder-watches/oauth";
import { scheduleFolderWatchPolling } from "@/queue/folder-watch";
import { getRedisConnection } from "@/queue/connection";

const pendingStateSchema = z.object({
  tenantId: z.uuid(),
  userId: z.string().min(1),
  provider: z.enum(["google_drive", "onedrive"]),
  folderId: z.string().min(1).max(1_024),
  folderName: z.string().min(1).max(240),
  templateKey: z.string().regex(/^(auto|[a-z0-9]+(?:-[a-z0-9]+)*)$/),
  templateVersion: z.number().int().positive().optional(),
}).strict();

function providerCredentials(provider: FolderWatchProvider) {
  return provider === "google_drive"
    ? { clientId: env.AUTH_GOOGLE_ID, clientSecret: env.AUTH_GOOGLE_SECRET }
    : { clientId: env.AUTH_MICROSOFT_ID, clientSecret: env.AUTH_MICROSOFT_SECRET };
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  try {
    const actor = await requireRole("owner", "admin");
    const state = requestUrl.searchParams.get("state");
    const code = requestUrl.searchParams.get("code");
    if (!state || !code || requestUrl.searchParams.has("error")) {
      return Response.json({ error: "Folder-watch authorization was not completed." }, { status: 400 });
    }

    const stored = await getRedisConnection().getdel(`folder-watch-oauth:${state}`);
    let stateValue: unknown;
    try {
      stateValue = stored ? JSON.parse(stored) as unknown : undefined;
    } catch {
      stateValue = undefined;
    }
    const parsedState = pendingStateSchema.safeParse(stateValue);
    if (
      !parsedState.success
      || parsedState.data.tenantId !== actor.tenantId
      || parsedState.data.userId !== actor.userId
    ) {
      return Response.json({ error: "Folder-watch authorization state expired or does not match this session." }, {
        status: 400,
      });
    }
    if (!env.AUTH_URL) {
      return Response.json({ error: "AUTH_URL must be configured for OAuth callbacks." }, { status: 503 });
    }
    const credentials = providerCredentials(parsedState.data.provider);
    if (!credentials.clientId || !credentials.clientSecret) {
      return Response.json({ error: "OAuth client credentials are not configured." }, { status: 503 });
    }
    const redirectUri = new URL("/api/folder-watches/callback", env.AUTH_URL).toString();
    const tokens = await exchangeFolderWatchAuthorizationCode(parsedState.data.provider, {
      code,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      redirectUri,
    });

    const connectionId = randomUUID();
    const encryptedSecrets = await encryptConnectionSecrets(actor.tenantId, connectionId, {
      refreshToken: tokens.refreshToken,
    });
    const watchId = randomUUID();
    await withTenant(actor.tenantId, async (tx) => {
      await tx.insert(connections).values({
        id: connectionId,
        tenantId: actor.tenantId,
        connectorId: parsedState.data.provider === "google_drive"
          ? "google-drive-folder-watch"
          : "onedrive-folder-watch",
        name: parsedState.data.folderName,
        config: { provider: parsedState.data.provider },
        encryptedSecrets,
      });
      await tx.insert(folderWatches).values({
        id: watchId,
        tenantId: actor.tenantId,
        connectionId,
        provider: parsedState.data.provider,
        folderId: parsedState.data.folderId,
        folderName: parsedState.data.folderName,
        templateKey: parsedState.data.templateKey,
        ...(parsedState.data.templateVersion ? { templateVersion: parsedState.data.templateVersion } : {}),
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "folder_watch.connected",
        entityType: "folder_watch",
        entityId: watchId,
        payload: {
          provider: parsedState.data.provider,
          folderName: parsedState.data.folderName,
          templateKey: parsedState.data.templateKey,
        },
      });
    });
    await scheduleFolderWatchPolling(actor.tenantId);
    return Response.redirect(new URL("/app?folderWatch=connected", env.AUTH_URL), 303);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to complete folder-watch authorization.", error);
    return Response.json({ error: "Unable to complete folder-watch authorization." }, { status: 500 });
  }
}
