import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import { MAX_INBOUND_EMAIL_BYTES } from "./email-security";
import type { ImapCredentials } from "./imap-credentials";

export { imapCredentialsSchema } from "./imap-credentials";

export interface ImapMessage {
  uid?: number;
  source?: Buffer;
}

export interface ImapClient {
  connect(): Promise<void>;
  getMailboxLock(mailbox: string): Promise<{ release(): void }>;
  search(query: { seen: false }, options: { uid: true; strict: true }): Promise<number[] | false | undefined>;
  fetch(
    range: number[],
    query: { uid: true; size: true; source: { maxLength: number } },
    options: { uid: true },
  ): AsyncIterable<ImapMessage>;
  messageFlagsAdd(uid: number, flags: string[], options: { uid: true }): Promise<boolean>;
  logout(): Promise<void>;
}

export interface ImapConnectionOptions {
  host: string;
  port: 993;
  servername: string;
  secure: true;
  auth: { user: string; pass: string };
  logger: false;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
  maxLiteralSize: number;
  maxResponseSize: number;
}

export type ImapClientFactory = (options: ImapConnectionOptions) => ImapClient;
export type ImapHostResolver = (host: string) => Promise<string>;

function isPublicIpv4(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second, third] = octets;
  if (first === undefined || second === undefined || third === undefined) return false;
  return first !== 0
    && first !== 10
    && !(first === 100 && second !== undefined && second >= 64 && second <= 127)
    && first !== 127
    && !(first === 169 && second === 254)
    && !(first === 172 && second !== undefined && second >= 16 && second <= 31)
    && !(first === 192 && second === 0 && third === 0)
    && !(first === 192 && second === 0 && third === 2)
    && !(first === 192 && second === 88 && third === 99)
    && !(first === 192 && second === 168)
    && !(first === 198 && second !== undefined && (second === 18 || second === 19))
    && !(first === 198 && second === 51 && third === 100)
    && !(first === 203 && second === 0 && third === 113)
    && first < 224;
}

export function isPublicImapAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;
  const normalized = address.toLowerCase();
  const groups = normalized.split(":");
  const firstGroup = Number.parseInt(groups[0] ?? "", 16);
  const secondGroup = Number.parseInt(groups[1] || "0", 16);
  return Number.isInteger(firstGroup)
    && (firstGroup & 0xe000) === 0x2000
    && !(firstGroup === 0x2001 && (secondGroup < 0x0200 || secondGroup === 0x0db8));
}

export async function resolvePublicImapHost(host: string) {
  if (isIP(host)) throw new Error("IMAP server must use a public DNS hostname.");
  const resolved = await lookup(host, { all: true, verbatim: true });
  const addresses = Array.isArray(resolved) ? resolved : [resolved];
  if (!addresses.length || addresses.some(({ address }) => !isPublicImapAddress(address))) {
    throw new Error("IMAP server must resolve exclusively to public IP addresses.");
  }
  const address = addresses[0]?.address;
  if (!address) throw new Error("IMAP server could not be resolved.");
  return address;
}

export async function pollImapInbox(
  credentials: ImapCredentials,
  processMessage: (source: Buffer) => Promise<number>,
  options: {
    createClient?: ImapClientFactory;
    resolveHost?: ImapHostResolver;
    maxMessages?: number;
  } = {},
) {
  const resolvedHost = await (options.resolveHost ?? resolvePublicImapHost)(credentials.host);
  const client = (options.createClient ?? ((connection) => new ImapFlow(connection)))({
    host: resolvedHost,
    port: 993,
    servername: credentials.host,
    secure: true,
    auth: { user: credentials.user, pass: credentials.password },
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
    maxLiteralSize: MAX_INBOUND_EMAIL_BYTES + 1,
    maxResponseSize: MAX_INBOUND_EMAIL_BYTES + 64 * 1024,
  });
  await client.connect();
  let processed = 0;
  try {
    const lock = await client.getMailboxLock(credentials.mailbox);
    try {
      const unseen = await client.search({ seen: false }, { uid: true, strict: true });
      if (!Array.isArray(unseen)) return processed;
      const messageUids = [...unseen].sort((left, right) => left - right).slice(0, options.maxMessages ?? 20);
      for await (const message of client.fetch(
        messageUids,
        { uid: true, size: true, source: { maxLength: MAX_INBOUND_EMAIL_BYTES + 1 } },
        { uid: true },
      )) {
        if (!message.uid || !message.source) continue;
        const status = await processMessage(message.source);
        if (status >= 500) throw new Error(`Inbound email processing returned retryable status ${status}.`);
        await client.messageFlagsAdd(message.uid, ["\\Seen"], { uid: true });
        processed += 1;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
  return processed;
}
