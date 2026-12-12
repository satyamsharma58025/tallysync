import { z } from "zod";
import { ConnectorError } from "@/connectors/errors";
import { safeHttpClient } from "@/connectors/webhook/safe-http";

export type FolderWatchProvider = "google_drive" | "onedrive";

export const FOLDER_WATCH_OAUTH_SCOPES = {
  google_drive: ["https://www.googleapis.com/auth/drive.file"],
  onedrive: ["offline_access", "Files.Read"],
} as const;

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const MICROSOFT_AUTH_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0";
const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
});
type HttpClient = Pick<typeof safeHttpClient, "request">;

interface OAuthCredentials {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

function validateRedirectUri(value: string) {
  let redirect: URL;
  try {
    redirect = new URL(value);
  } catch {
    throw new ConnectorError("INVALID_CREDENTIALS", "The OAuth redirect URI is invalid.", false);
  }
  if (redirect.protocol !== "https:" && redirect.hostname !== "localhost") {
    throw new ConnectorError("INVALID_CREDENTIALS", "The OAuth redirect URI must use HTTPS.", false);
  }
  return redirect.toString();
}

function tokenEndpoint(provider: FolderWatchProvider) {
  return provider === "google_drive" ? GOOGLE_TOKEN_URL : `${MICROSOFT_AUTH_BASE}/token`;
}

function tokenScopes(provider: FolderWatchProvider) {
  return FOLDER_WATCH_OAUTH_SCOPES[provider].join(" ");
}

function parseTokenResponse(body: string, previousRefreshToken?: string) {
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(body) as unknown;
  } catch {
    throw new ConnectorError("AUTHENTICATION_FAILED", "The provider returned an invalid OAuth response.", false);
  }
  const parsed = tokenResponseSchema.safeParse(parsedBody);
  if (!parsed.success) {
    throw new ConnectorError("AUTHENTICATION_FAILED", "The provider did not return valid OAuth tokens.", false);
  }
  const refreshToken = parsed.data.refresh_token ?? previousRefreshToken;
  if (!refreshToken) {
    throw new ConnectorError(
      "AUTHENTICATION_FAILED",
      "The provider did not return an offline refresh token; reconnect and grant offline access.",
      false,
    );
  }
  return {
    accessToken: parsed.data.access_token,
    refreshToken,
    expiresIn: parsed.data.expires_in,
  };
}

function throwForProviderStatus(status: number): never {
  if (status === 401 || status === 400) {
    throw new ConnectorError("AUTHENTICATION_FAILED", "The provider rejected the OAuth credentials.", false);
  }
  if (status === 403) {
    throw new ConnectorError("AUTHORIZATION_FAILED", "The provider denied folder access.", false);
  }
  if (status === 408) throw new ConnectorError("NETWORK_TIMEOUT", "The provider OAuth request timed out.", true);
  if (status === 429) throw new ConnectorError("RATE_LIMITED", "The provider is rate-limiting OAuth requests.", true);
  if (status >= 500) throw new ConnectorError("HTTP_5XX", `The provider returned HTTP ${status}.`, true);
  throw new ConnectorError("HTTP_4XX", `The provider returned HTTP ${status}.`, false);
}

export function createFolderWatchAuthorizationUrl(
  provider: FolderWatchProvider,
  clientId: string,
  redirectUri: string,
  state: string,
) {
  if (!clientId || !state || state.length < 32) {
    throw new ConnectorError("INVALID_CREDENTIALS", "OAuth client details or state are invalid.", false);
  }
  const redirect = validateRedirectUri(redirectUri);
  const authorizationUrl = provider === "google_drive"
    ? new URL("https://accounts.google.com/o/oauth2/v2/auth")
    : new URL(`${MICROSOFT_AUTH_BASE}/authorize`);
  authorizationUrl.searchParams.set("client_id", clientId);
  authorizationUrl.searchParams.set("redirect_uri", redirect);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("response_mode", "query");
  authorizationUrl.searchParams.set("scope", tokenScopes(provider));
  authorizationUrl.searchParams.set("state", state);
  if (provider === "google_drive") {
    authorizationUrl.searchParams.set("access_type", "offline");
    authorizationUrl.searchParams.set("include_granted_scopes", "true");
    authorizationUrl.searchParams.set("prompt", "consent");
  }
  return authorizationUrl.toString();
}

async function requestTokens(
  provider: FolderWatchProvider,
  params: URLSearchParams,
  client: HttpClient,
  previousRefreshToken?: string,
) {
  const response = await client.request(tokenEndpoint(provider), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
    timeoutMs: 10_000,
    maxResponseBytes: 32 * 1024,
    maxRedirects: 0,
  });
  if (response.status < 200 || response.status >= 300) throwForProviderStatus(response.status);
  return parseTokenResponse(response.body, previousRefreshToken);
}

export async function exchangeFolderWatchAuthorizationCode(
  provider: FolderWatchProvider,
  input: OAuthCredentials,
  client: HttpClient = safeHttpClient,
) {
  const redirectUri = validateRedirectUri(input.redirectUri);
  const params = new URLSearchParams({
    client_id: input.clientId,
    client_secret: input.clientSecret,
    code: input.code,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
    ...(provider === "onedrive" ? { scope: tokenScopes(provider) } : {}),
  });
  return requestTokens(provider, params, client);
}

export async function refreshFolderWatchToken(
  provider: FolderWatchProvider,
  input: { clientId: string; clientSecret: string; refreshToken: string },
  client: HttpClient = safeHttpClient,
) {
  const params = new URLSearchParams({
    client_id: input.clientId,
    client_secret: input.clientSecret,
    refresh_token: input.refreshToken,
    grant_type: "refresh_token",
    ...(provider === "onedrive" ? { scope: tokenScopes(provider) } : {}),
  });
  return requestTokens(provider, params, client, input.refreshToken);
}
