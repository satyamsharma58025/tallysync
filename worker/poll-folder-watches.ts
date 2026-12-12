import { and, eq } from "drizzle-orm";
import { ConnectorError } from "../src/connectors/errors";
import { MalwareDetectedError } from "../src/storage/antivirus";
import { UploadInspectionError } from "../src/storage/file-inspection";
import { decryptConnectionSecrets, encryptConnectionSecrets } from "../src/connectors/tenant-key-store";
import { withTenant } from "../src/db";
import { auditEvents, connections, folderWatches } from "../src/db/schema";
import { env } from "../src/env";
import { pollGoogleDriveFolder, pollOneDriveFolder } from "../src/folder-watches/providers";
import { refreshFolderWatchToken } from "../src/folder-watches/oauth";
import type { FolderWatchPollJobData } from "../src/queue/folder-watch";
import { ingestFolderWatchFile } from "../src/folder-watches/ingest";

const reauthorizationCodes = new Set(["AUTHENTICATION_FAILED", "AUTHORIZATION_FAILED"]);

function rejectedFileCode(error: unknown) {
  if (error instanceof MalwareDetectedError) return "MALWARE_DETECTED";
  if (error instanceof UploadInspectionError) return "UPLOAD_REJECTED";
  if (
    error instanceof ConnectorError
    && ["RESPONSE_TOO_LARGE", "SSRF_BLOCKED", "HTTP_4XX"].includes(error.code)
  ) return error.code;
  return undefined;
}

function providerCredentials(provider: "google_drive" | "onedrive") {
  const credentials = provider === "google_drive"
    ? { clientId: env.AUTH_GOOGLE_ID, clientSecret: env.AUTH_GOOGLE_SECRET }
    : { clientId: env.AUTH_MICROSOFT_ID, clientSecret: env.AUTH_MICROSOFT_SECRET };
  if (!credentials.clientId || !credentials.clientSecret) {
    throw new Error("Folder-watch OAuth client credentials are not configured.");
  }
  return { clientId: credentials.clientId, clientSecret: credentials.clientSecret };
}

async function pollWatch(tenantId: string, watch: {
  id: string;
  connectionId: string;
  provider: "google_drive" | "onedrive";
  folderId: string;
  templateKey: string;
  templateVersion: number | null;
  lastErrorCode: string | null;
  connectionSecrets: Record<string, unknown>;
}) {
  const now = new Date();
  try {
    const encryptedSecrets = watch.connectionSecrets as Record<string, import("../src/connectors/secrets").EncryptedSecret>;
    const secrets = await decryptConnectionSecrets(tenantId, watch.connectionId, encryptedSecrets);
    if (!secrets.refreshToken) throw new ConnectorError("AUTHENTICATION_FAILED", "Folder-watch refresh token is missing.", false);
    const credentials = providerCredentials(watch.provider);
    const tokens = await refreshFolderWatchToken(watch.provider, {
      ...credentials,
      refreshToken: secrets.refreshToken,
    });
    const cursorName = `folder_watch_cursor_${watch.id}`;
    const cursor = secrets[cursorName];
    const changes = watch.provider === "google_drive"
      ? await pollGoogleDriveFolder({
        accessToken: tokens.accessToken,
        folderId: watch.folderId,
        ...(cursor ? { cursor } : {}),
      })
      : await pollOneDriveFolder({
        accessToken: tokens.accessToken,
        folderId: watch.folderId,
        ...(cursor ? { cursor } : {}),
      });

    for (const file of changes.files) {
      try {
        await ingestFolderWatchFile({
          tenantId,
          watch,
          file,
          accessToken: tokens.accessToken,
        });
      } catch (error) {
        const errorCode = rejectedFileCode(error);
        if (!errorCode) throw error;
        await withTenant(tenantId, (tx) => tx.insert(auditEvents).values({
          tenantId,
          action: "folder_watch.file_rejected",
          entityType: "folder_watch",
          entityId: watch.id,
          payload: { provider: watch.provider, providerFileId: file.id, errorCode },
        }));
      }
    }

    const updatedSecrets = await encryptConnectionSecrets(tenantId, watch.connectionId, {
      ...secrets,
      refreshToken: tokens.refreshToken,
      [cursorName]: changes.cursor,
    });
    await withTenant(tenantId, async (tx) => {
      await tx.update(connections).set({ encryptedSecrets: updatedSecrets })
        .where(and(
          eq(connections.id, watch.connectionId),
          eq(connections.tenantId, tenantId),
        ));
      await tx.update(folderWatches).set({
        lastPolledAt: now,
        lastErrorCode: null,
        lastErrorAt: null,
      }).where(and(
        eq(folderWatches.id, watch.id),
        eq(folderWatches.tenantId, tenantId),
      ));
      if (watch.lastErrorCode) {
        await tx.insert(auditEvents).values({
          tenantId,
          action: "folder_watch.poll_recovered",
          entityType: "folder_watch",
          entityId: watch.id,
          payload: { provider: watch.provider },
        });
      }
    });
    return { files: changes.files.length, failed: false };
  } catch (error) {
    const errorCode = error instanceof ConnectorError ? error.code : "POLL_FAILED";
    const needsReauthorization = reauthorizationCodes.has(errorCode);
    await withTenant(tenantId, async (tx) => {
      await tx.update(folderWatches).set({
        ...(needsReauthorization ? { status: "reauthorization_required" as const } : {}),
        lastPolledAt: now,
        lastErrorCode: errorCode,
        lastErrorAt: now,
      }).where(and(
        eq(folderWatches.id, watch.id),
        eq(folderWatches.tenantId, tenantId),
      ));
      if (watch.lastErrorCode !== errorCode) {
        await tx.insert(auditEvents).values({
          tenantId,
          action: "folder_watch.poll_failed",
          entityType: "folder_watch",
          entityId: watch.id,
          payload: { provider: watch.provider, errorCode },
        });
      }
    });
    console.error(`Folder watch ${watch.id} polling failed (${errorCode}).`, error);
    return { files: 0, failed: true };
  }
}

export async function pollTenantFolderWatches(job: FolderWatchPollJobData) {
  const watches = await withTenant(job.tenantId, (tx) =>
    tx.select({
      id: folderWatches.id,
      connectionId: folderWatches.connectionId,
      provider: folderWatches.provider,
      folderId: folderWatches.folderId,
      templateKey: folderWatches.templateKey,
      templateVersion: folderWatches.templateVersion,
      lastErrorCode: folderWatches.lastErrorCode,
      connectionSecrets: connections.encryptedSecrets,
    }).from(folderWatches)
      .innerJoin(connections, and(
        eq(connections.id, folderWatches.connectionId),
        eq(connections.tenantId, folderWatches.tenantId),
      ))
      .where(and(
        eq(folderWatches.tenantId, job.tenantId),
        eq(folderWatches.status, "active"),
        eq(connections.status, "active"),
      )),
  );
  let processed = 0;
  let failed = 0;
  for (const watch of watches) {
    const result = await pollWatch(job.tenantId, watch);
    processed += result.files;
    if (result.failed) failed += 1;
  }
  return { processed, failed };
}
