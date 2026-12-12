import { describe, expect, it } from "vitest";
import {
  createFolderWatchAuthorizationUrl,
  exchangeFolderWatchAuthorizationCode,
  refreshFolderWatchToken,
} from "../src/folder-watches/oauth";
import type { SafeHttpRequestOptions } from "../src/connectors/webhook/safe-http";

function fakeClient(responseBody: string) {
  const requests: Array<{ url: string; options: SafeHttpRequestOptions }> = [];
  return {
    requests,
    client: {
      request: async (url: string | URL, options: SafeHttpRequestOptions) => {
        requests.push({ url: url.toString(), options });
        return { status: 200, headers: {}, body: responseBody };
      },
    },
  };
}

describe("folder watch OAuth", () => {
  it("requests only the configured least-privilege provider scopes", () => {
    const url = new URL(createFolderWatchAuthorizationUrl(
      "onedrive",
      "client-id",
      "https://app.example.test/oauth/callback",
      "state-value-that-is-long-enough-123456",
    ));
    expect(url.searchParams.get("scope")).toBe("offline_access Files.Read");
    expect(url.searchParams.get("state")).toBe("state-value-that-is-long-enough-123456");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("exchanges authorization codes without logging or returning credentials in a URL", async () => {
    const { client, requests } = fakeClient(JSON.stringify({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
    }));
    const result = await exchangeFolderWatchAuthorizationCode("google_drive", {
      code: "authorization-code",
      clientId: "client-id",
      clientSecret: "private-client-secret",
      redirectUri: "https://app.example.test/oauth/callback",
    }, client);

    expect(result).toEqual({ accessToken: "access", refreshToken: "refresh", expiresIn: 3600 });
    expect(requests[0]?.url).toBe("https://oauth2.googleapis.com/token");
    expect(requests[0]?.url).not.toContain("private-client-secret");
    expect(new URLSearchParams(requests[0]?.options.body).get("client_secret")).toBe("private-client-secret");
    expect(requests[0]?.options.maxRedirects).toBe(0);
  });

  it("preserves a refresh token when Microsoft rotates only the access token", async () => {
    const { client } = fakeClient(JSON.stringify({ access_token: "refreshed-access", expires_in: 1800 }));
    await expect(refreshFolderWatchToken("onedrive", {
      clientId: "client-id",
      clientSecret: "client-secret",
      refreshToken: "existing-refresh",
    }, client)).resolves.toEqual({
      accessToken: "refreshed-access",
      refreshToken: "existing-refresh",
      expiresIn: 1800,
    });
  });

  it("rejects insecure redirect URIs", () => {
    expect(() => createFolderWatchAuthorizationUrl(
      "google_drive",
      "client-id",
      "http://app.example.test/callback",
      "state-value-that-is-long-enough-123456",
    )).toThrow("must use HTTPS");
  });
});
