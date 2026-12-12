import { describe, expect, it } from "vitest";
import {
  downloadFolderWatchFile,
  pollGoogleDriveFolder,
  pollOneDriveFolder,
} from "../src/folder-watches/providers";
import type { SafeHttpRequestOptions } from "../src/connectors/webhook/safe-http";

function fakeClient(...bodies: string[]) {
  const requests: Array<{ url: string; options: SafeHttpRequestOptions }> = [];
  return {
    requests,
    client: {
      request: async (url: string | URL, options: SafeHttpRequestOptions) => {
        requests.push({ url: url.toString(), options });
        const body = bodies.shift();
        if (body === undefined) throw new Error("Unexpected provider request.");
        return { status: 200, headers: {}, body };
      },
    },
  };
}

describe("folder watch provider polling", () => {
  it("uses Google change tokens and keeps only live files in the selected folder", async () => {
    const { client, requests } = fakeClient(
      JSON.stringify({ startPageToken: "start-1" }),
      JSON.stringify({
        newStartPageToken: "start-2",
        changes: [
          { fileId: "file-1", file: { id: "file-1", name: "invoice.pdf", mimeType: "application/pdf", parents: ["folder"] } },
          { fileId: "file-2", removed: true, file: { id: "file-2", name: "old.pdf", mimeType: "application/pdf", parents: ["folder"] } },
          { fileId: "file-3", file: { id: "file-3", name: "other.pdf", mimeType: "application/pdf", parents: ["other"] } },
        ],
      }),
    );
    const result = await pollGoogleDriveFolder({
      accessToken: "access",
      folderId: "folder",
    }, client);

    expect(result).toEqual({
      cursor: "start-2",
      files: [{ id: "file-1", name: "invoice.pdf", mimeType: "application/pdf" }],
    });
    expect(new URL(requests[1]!.url).searchParams.get("pageToken")).toBe("start-1");
    expect(requests[0]!.options.headers.authorization).toBe("Bearer access");
  });

  it("keeps the OneDrive delta cursor and skips deleted items and folders", async () => {
    const cursor = "https://graph.microsoft.com/v1.0/me/drive/items/folder/delta?token=next";
    const downloadUrl = "https://tenant.example.test/download";
    const { client } = fakeClient(JSON.stringify({
      "@odata.nextLink": cursor,
      value: [
        {
          id: "file-1",
          name: "receipt.pdf",
          size: 12,
          file: { mimeType: "application/pdf" },
          parentReference: { id: "folder" },
          "@microsoft.graph.downloadUrl": downloadUrl,
        },
        { id: "folder-2", name: "Nested", folder: { childCount: 0 }, parentReference: { id: "folder" } },
        { id: "file-2", name: "deleted.pdf", file: { mimeType: "application/pdf" }, deleted: { state: "deleted" } },
      ],
    }));

    await expect(pollOneDriveFolder({ accessToken: "access", folderId: "folder" }, client)).resolves.toEqual({
      cursor,
      files: [{
        id: "file-1",
        name: "receipt.pdf",
        mimeType: "application/pdf",
        size: 12,
        downloadUrl,
      }],
    });
  });

  it("rejects a OneDrive cursor that could send bearer credentials off-provider", async () => {
    const { client, requests } = fakeClient();
    await expect(pollOneDriveFolder({
      accessToken: "access",
      folderId: "folder",
      cursor: "https://attacker.example.test/steal",
    }, client)).rejects.toThrow("not trusted");
    expect(requests).toHaveLength(0);
  });

  it("drops Google bearer credentials before following the provider download redirect", async () => {
    const calls: Array<{ url: string; authorization: string | undefined }> = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = input instanceof URL ? input.toString() : String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, authorization: headers.get("authorization") ?? undefined });
      return calls.length === 1
        ? new Response(null, {
          status: 302,
          headers: { location: "https://drive.googleusercontent.com/file-content" },
        })
        : new Response("%PDF-1.4", { status: 200 });
    };

    const bytes = await downloadFolderWatchFile("google_drive", {
      accessToken: "secret-access-token",
      fileId: "file-id",
    }, fetcher);

    expect(Buffer.from(bytes).toString()).toBe("%PDF-1.4");
    expect(calls.map((call) => call.authorization)).toEqual(["Bearer secret-access-token", undefined]);
  });

  it("rejects a download URL outside the provider host allowlist before fetching", async () => {
    let fetched = false;
    const fetcher: typeof fetch = async () => {
      fetched = true;
      return new Response("unexpected");
    };
    await expect(downloadFolderWatchFile("onedrive", {
      accessToken: "secret-access-token",
      fileId: "file-id",
      downloadUrl: "https://attacker.example.test/file",
    }, fetcher)).rejects.toThrow("not allowed");
    expect(fetched).toBe(false);
  });
});
