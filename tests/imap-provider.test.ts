import { describe, expect, it, vi } from "vitest";
import {
  imapCredentialsSchema,
  isPublicImapAddress,
  pollImapInbox,
  resolvePublicImapHost,
  type ImapClient,
} from "../src/ingestion/imap-provider";

const credentials = imapCredentialsSchema.parse({
  host: "imap.example.test",
  user: "tenant@example.test",
  password: "local-test-password",
});

function fakeClient(messages: Array<{ uid: number; source: Buffer }>) {
  const state = {
    requestedUids: [] as number[],
    seenUids: [] as number[],
    released: false,
    loggedOut: false,
  };
  const client: ImapClient = {
    connect: vi.fn(async () => undefined),
    getMailboxLock: vi.fn(async () => ({
      release: () => {
        state.released = true;
      },
    })),
    search: vi.fn(async () => messages.map(({ uid }) => uid)),
    fetch: vi.fn(async function* (uids: number[]) {
      state.requestedUids = uids;
      for (const message of messages.filter(({ uid }) => uids.includes(uid))) yield message;
    }),
    messageFlagsAdd: vi.fn(async (uid: number) => {
      state.seenUids.push(uid);
      return true;
    }),
    logout: vi.fn(async () => {
      state.loggedOut = true;
    }),
  };
  return { client, state };
}

describe("tenant IMAP polling provider", () => {
  it("accepts only public addresses and requires hostname-based TLS", () => {
    expect(isPublicImapAddress("8.8.8.8")).toBe(true);
    expect(isPublicImapAddress("2001:4860:4860::8888")).toBe(true);
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.1.2",
      "192.168.1.2",
      "169.254.1.1",
      "203.0.113.4",
      "::1",
      "fd00::1",
      "fe80::1",
      "2001:20::1",
      "2001:db8::1",
    ]) {
      expect(isPublicImapAddress(address), address).toBe(false);
    }
    expect(imapCredentialsSchema.safeParse({
      host: "127.0.0.1",
      port: 993,
      user: "tenant",
      password: "secret",
    }).success).toBe(false);
    expect(imapCredentialsSchema.safeParse({
      host: "localhost",
      port: 993,
      user: "tenant",
      password: "secret",
    }).success).toBe(false);
  });

  it("rejects a hostname that resolves to a private address", async () => {
    await expect(resolvePublicImapHost("localhost"))
      .rejects.toThrow("resolve exclusively to public IP addresses");
  });

  it("polls a bounded batch over TLS and marks messages read only after processing", async () => {
    const { client, state } = fakeClient([
      { uid: 3, source: Buffer.from("message-3") },
      { uid: 1, source: Buffer.from("message-1") },
      { uid: 2, source: Buffer.from("message-2") },
    ]);
    let connection: { host: string; servername: string; secure: true } | undefined;
    const processMessage = vi.fn(async () => 202);

    const processed = await pollImapInbox(credentials, processMessage, {
      maxMessages: 2,
      resolveHost: async () => "8.8.8.8",
      createClient: (options) => {
        connection = options;
        return client;
      },
    });

    expect(processed).toBe(2);
    expect(connection).toMatchObject({
      host: "8.8.8.8",
      servername: "imap.example.test",
      secure: true,
    });
    expect(state.requestedUids).toEqual([1, 2]);
    expect(state.seenUids).toEqual([1, 2]);
    expect(processMessage).toHaveBeenCalledTimes(2);
    expect(state.released).toBe(true);
    expect(state.loggedOut).toBe(true);
  });

  it("leaves retryable messages unseen and still releases the mailbox and connection", async () => {
    const { client, state } = fakeClient([{ uid: 9, source: Buffer.from("retry") }]);

    await expect(pollImapInbox(credentials, async () => 503, {
      resolveHost: async () => "8.8.8.8",
      createClient: () => client,
    })).rejects.toThrow("retryable status 503");

    expect(state.seenUids).toEqual([]);
    expect(state.released).toBe(true);
    expect(state.loggedOut).toBe(true);
  });
});
