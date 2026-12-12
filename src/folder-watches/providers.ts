import { z } from "zod";
import { isIP } from "node:net";
import { ConnectorError } from "@/connectors/errors";
import { isPublicAddress } from "@/connectors/webhook/safe-http";
import { safeHttpClient } from "@/connectors/webhook/safe-http";
import { MAX_UPLOAD_BYTES } from "@/storage/upload-constraints";

interface HttpClient {
  request: typeof safeHttpClient.request;
}

export interface FolderWatchFile {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
  downloadUrl?: string;
}

export interface FolderWatchChanges {
  cursor: string;
  files: FolderWatchFile[];
}

type BinaryFetcher = typeof fetch;

const driveFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  parents: z.array(z.string()).optional(),
  size: z.string().optional(),
  trashed: z.boolean().optional(),
});
const googlePageSchema = z.object({
  nextPageToken: z.string().optional(),
  newStartPageToken: z.string().optional(),
  changes: z.array(z.object({
    removed: z.boolean().optional(),
    fileId: z.string().optional(),
    file: driveFileSchema.optional(),
  })).default([]),
});
const graphFileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  size: z.number().int().nonnegative().optional(),
  file: z.object({ mimeType: z.string().min(1) }).optional(),
  folder: z.object({ childCount: z.number().int().nonnegative().optional() }).optional(),
  parentReference: z.object({ id: z.string().optional() }).optional(),
  deleted: z.object({ state: z.string().optional() }).optional(),
  "@microsoft.graph.downloadUrl": z.string().url().optional(),
});
const graphPageSchema = z.object({
  value: z.array(graphFileSchema).default([]),
  "@odata.nextLink": z.string().url().optional(),
  "@odata.deltaLink": z.string().url().optional(),
});

function throwForProviderStatus(status: number): never {
  if (status === 401) throw new ConnectorError("AUTHENTICATION_FAILED", "Folder-watch authorization expired.", false);
  if (status === 403) throw new ConnectorError("AUTHORIZATION_FAILED", "Folder access was revoked.", false);
  if (status === 408) throw new ConnectorError("NETWORK_TIMEOUT", "The folder provider timed out.", true);
  if (status === 429) throw new ConnectorError("RATE_LIMITED", "The folder provider is rate-limiting requests.", true);
  if (status >= 500) throw new ConnectorError("HTTP_5XX", `The folder provider returned HTTP ${status}.`, true);
  throw new ConnectorError("HTTP_4XX", `The folder provider returned HTTP ${status}.`, false);
}

async function getJson(url: string, accessToken: string, client: HttpClient) {
  const response = await client.request(url, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    timeoutMs: 15_000,
    maxResponseBytes: 2 * 1024 * 1024,
    maxRedirects: 0,
  });
  if (response.status < 200 || response.status >= 300) throwForProviderStatus(response.status);
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new ConnectorError("HTTP_4XX", "The folder provider returned invalid JSON.", false);
  }
}

export async function pollGoogleDriveFolder(
  input: { accessToken: string; folderId: string; cursor?: string },
  client: HttpClient = safeHttpClient,
): Promise<FolderWatchChanges> {
  let pageToken = input.cursor;
  if (!pageToken) {
    const startUrl = new URL("https://www.googleapis.com/drive/v3/changes/startPageToken");
    startUrl.searchParams.set("fields", "startPageToken");
    const start = z.object({ startPageToken: z.string().min(1) }).parse(
      await getJson(startUrl.toString(), input.accessToken, client),
    );
    pageToken = start.startPageToken;
  }
  const changesUrl = new URL("https://www.googleapis.com/drive/v3/changes");
  changesUrl.searchParams.set("pageToken", pageToken);
  changesUrl.searchParams.set("includeItemsFromAllDrives", "true");
  changesUrl.searchParams.set("supportsAllDrives", "true");
  changesUrl.searchParams.set("fields", "nextPageToken,newStartPageToken,changes(removed,fileId,file(id,name,mimeType,parents,size,trashed))");
  const page = googlePageSchema.parse(await getJson(changesUrl.toString(), input.accessToken, client));
  const cursor = page.nextPageToken ?? page.newStartPageToken ?? pageToken;
  const files = page.changes.flatMap(({ removed, file }) => {
    if (!file || removed || file.trashed || !file.parents?.includes(input.folderId)) return [];
    return [{
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      ...(file.size && /^\d+$/.test(file.size) ? { size: Number(file.size) } : {}),
    }];
  });
  return { cursor, files };
}

function validateGraphCursor(cursor: string, folderId: string) {
  let url: URL;
  try {
    url = new URL(cursor);
  } catch {
    throw new ConnectorError("INVALID_CREDENTIALS", "The OneDrive change cursor is invalid.", false);
  }
  const expectedPath = `/v1.0/me/drive/items/${encodeURIComponent(folderId)}/delta`;
  if (
    url.protocol !== "https:"
    || url.hostname !== "graph.microsoft.com"
    || url.username
    || url.password
    || url.pathname !== expectedPath
  ) {
    throw new ConnectorError("INVALID_CREDENTIALS", "The OneDrive change cursor is not trusted.", false);
  }
  return url.toString();
}

export async function pollOneDriveFolder(
  input: { accessToken: string; folderId: string; cursor?: string },
  client: HttpClient = safeHttpClient,
): Promise<FolderWatchChanges> {
  const initialUrl = new URL(
    `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(input.folderId)}/delta`,
  );
  initialUrl.searchParams.set("$select", "id,name,file,folder,parentReference,size,deleted");
  const url = input.cursor
    ? validateGraphCursor(input.cursor, input.folderId)
    : initialUrl.toString();
  const page = graphPageSchema.parse(await getJson(url, input.accessToken, client));
  const cursor = page["@odata.nextLink"] ?? page["@odata.deltaLink"];
  if (!cursor) throw new ConnectorError("HTTP_4XX", "OneDrive did not return a continuation cursor.", false);
  validateGraphCursor(cursor, input.folderId);
  const files = page.value.flatMap((item) => {
    if (
      !item.file
      || item.folder
      || item.deleted
      || item.parentReference?.id !== input.folderId
      || !item["@microsoft.graph.downloadUrl"]
    ) return [];
    return [{
      id: item.id,
      name: item.name,
      mimeType: item.file.mimeType,
      ...(item.size !== undefined ? { size: item.size } : {}),
      downloadUrl: item["@microsoft.graph.downloadUrl"],
    }];
  });
  return { cursor, files };
}

function assertDownloadHost(provider: "google_drive" | "onedrive", url: URL) {
  const host = url.hostname.toLowerCase();
  const providerHost = provider === "google_drive"
    ? ["googleapis.com", "googleusercontent.com", "google.com"]
    : ["sharepoint.com", "sharepointonline.com", "1drv.com"];
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.hash
    || (isIP(host) && !isPublicAddress(host))
    || !providerHost.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
  ) {
    throw new ConnectorError("SSRF_BLOCKED", "The provider download URL is not allowed.", false);
  }
}

async function readLimitedResponse(response: Response) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
    throw new ConnectorError("RESPONSE_TOO_LARGE", "The provider file exceeds the upload size limit.", false);
  }
  if (!response.body) throw new ConnectorError("HTTP_4XX", "The provider returned an empty file.", false);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_UPLOAD_BYTES) {
      await reader.cancel();
      throw new ConnectorError("RESPONSE_TOO_LARGE", "The provider file exceeds the upload size limit.", false);
    }
    chunks.push(value);
  }
  if (!total) throw new ConnectorError("HTTP_4XX", "The provider returned an empty file.", false);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function downloadFolderWatchFile(
  provider: "google_drive" | "onedrive",
  input: { accessToken: string; fileId: string; downloadUrl?: string },
  fetcher: BinaryFetcher = fetch,
) {
  let target = provider === "google_drive"
    ? new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}?alt=media`)
    : input.downloadUrl ? new URL(input.downloadUrl) : undefined;
  if (!target) throw new ConnectorError("HTTP_4XX", "OneDrive did not provide a file download URL.", false);
  let sendAuthorization = provider === "google_drive";
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    assertDownloadHost(provider, target);
    const response: Response = await fetcher(target, {
      method: "GET",
      headers: sendAuthorization ? { authorization: `Bearer ${input.accessToken}` } : {},
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location: string | null = response.headers.get("location");
      if (!location || redirects === 3) {
        throw new ConnectorError("DESTINATION_REJECTED", "The provider file exceeded the redirect limit.", false);
      }
      target = new URL(location, target);
      sendAuthorization = false;
      continue;
    }
    if (response.status < 200 || response.status >= 300) throwForProviderStatus(response.status);
    return readLimitedResponse(response);
  }
  throw new ConnectorError("DESTINATION_REJECTED", "The provider file exceeded the redirect limit.", false);
}
