import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { request as httpsRequest } from "node:https";
import { ConnectorError } from "../errors";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export interface SafeHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface SafeHttpRequestOptions {
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRedirects?: number;
}

export type HostResolver = (hostname: string) => Promise<ResolvedAddress[]>;
export type PinnedSender = (
  target: URL,
  address: ResolvedAddress,
  options: Required<Pick<SafeHttpRequestOptions, "method" | "headers" | "timeoutMs" | "maxResponseBytes">>
    & Pick<SafeHttpRequestOptions, "body">,
) => Promise<SafeHttpResponse>;

const blockedHostnames = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.azure.internal",
  "instance-data.ec2.internal",
]);

function ipv4IsPublic(address: string) {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }
  const [a, b, c] = octets;
  if (
    address === "168.63.129.16"
    || a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 88 && c === 99)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
  ) return false;
  return true;
}

function parseIpv6Groups(address: string): number[] | null {
  if (address.includes("%")) return null;
  const halves = address.toLowerCase().split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half: string) => {
    const groups: number[] = [];
    for (const part of half ? half.split(":") : []) {
      if (part.includes(".")) {
        if (isIP(part) !== 4) return null;
        const [a, b, c, d] = part.split(".").map(Number);
        groups.push((a << 8) | b, (c << 8) | d);
      } else {
        if (!/^[\da-f]{1,4}$/.test(part)) return null;
        groups.push(Number.parseInt(part, 16));
      }
    }
    return groups;
  };
  const left = parseHalf(halves[0]);
  const right = parseHalf(halves[1] ?? "");
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function ipv6IsPublic(address: string) {
  const groups = parseIpv6Groups(address);
  if (!groups) return false;
  const mappedIpv4 = groups.slice(0, 5).every((group) => group === 0)
    && groups[5] === 0xffff;
  if (mappedIpv4) {
    const high = groups[6];
    const low = groups[7];
    return ipv4IsPublic([
      high >> 8,
      high & 255,
      low >> 8,
      low & 255,
    ].join("."));
  }

  const first = groups[0];
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && (groups[1] <= 0x01ff || groups[1] === 0x0db8)) return false;
  if (first === 0x2002) return false;
  return true;
}

export function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return ipv4IsPublic(address);
  if (family === 6) return ipv6IsPublic(address);
  return false;
}

function normalizedHostname(target: URL) {
  return target.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export function assertSafeDestination(target: URL) {
  const hostname = normalizedHostname(target);
  if (
    target.protocol !== "https:"
    || target.username
    || target.password
    || target.hash
    || blockedHostnames.has(hostname)
    || hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname.endsWith(".local")
    || hostname.endsWith(".internal")
  ) {
    throw new ConnectorError("SSRF_BLOCKED", "The destination URL is not allowed.", false);
  }
  if (isIP(hostname) && !isPublicAddress(hostname)) {
    throw new ConnectorError("SSRF_BLOCKED", "The destination URL is not allowed.", false);
  }
}

export function redactUrlQuery(value: string) {
  const target = new URL(value);
  if (target.search) target.search = "?[REDACTED]";
  return target.toString();
}

async function resolvePublicAddresses(hostname: string): Promise<ResolvedAddress[]> {
  const records = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) as 4 | 6 }]
    : await lookup(hostname, { all: true, verbatim: true });
  if (records.length === 0 || records.some((record) => !isPublicAddress(record.address))) {
    throw new ConnectorError("SSRF_BLOCKED", "The destination resolves to a restricted network address.", false);
  }
  return records.map((record) => ({
    address: record.address,
    family: record.family as 4 | 6,
  }));
}

function makePinnedSender(): PinnedSender {
  return (target, address, options) => new Promise((resolve, reject) => {
    const pinnedLookup: LookupFunction = (_hostname, lookupOptions, callback) => {
      const result = { address: address.address, family: address.family };
      if (typeof lookupOptions === "object" && lookupOptions.all) callback(null, [result]);
      else callback(null, result.address, result.family);
    };
    const req = httpsRequest(target, {
      method: options.method,
      headers: options.headers,
      lookup: pinnedLookup,
      maxHeaderSize: 16 * 1024,
    }, (response) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on("data", (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buffer.byteLength;
        if (totalBytes > options.maxResponseBytes) {
          req.destroy(new ConnectorError("RESPONSE_TOO_LARGE", "The destination response exceeded the size limit.", false));
          return;
        }
        chunks.push(buffer);
      });
      response.on("end", () => {
        const headers = Object.fromEntries(
          Object.entries(response.headers)
            .filter((entry): entry is [string, string | string[]] => entry[1] !== undefined)
            .map(([name, value]) => [name.toLowerCase(), Array.isArray(value) ? value.join(", ") : value]),
        );
        resolve({
          status: response.statusCode ?? 0,
          headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });

    const timeout = setTimeout(() => {
      req.destroy(new ConnectorError("NETWORK_TIMEOUT", "The destination request timed out.", true));
    }, options.timeoutMs);
    req.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    req.once("close", () => clearTimeout(timeout));
    req.end(options.body);
  });
}

function validateHeaders(headers: Record<string, string>) {
  const reservedHeaders = new Set([
    "connection",
    "content-length",
    "host",
    "transfer-encoding",
  ]);
  let totalBytes = 0;
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\r\n]/.test(value)) {
      throw new ConnectorError("INVALID_MAPPING", "A configured request header is invalid.", false);
    }
    if (reservedHeaders.has(name.toLowerCase())) {
      throw new ConnectorError("INVALID_MAPPING", "A configured request header is reserved.", false);
    }
    totalBytes += Buffer.byteLength(name) + Buffer.byteLength(value);
  }
  if (totalBytes > 16 * 1024) {
    throw new ConnectorError("INVALID_MAPPING", "Configured request headers exceed the size limit.", false);
  }
}

export function createSafeHttpClient(dependencies: {
  resolve?: HostResolver;
  send?: PinnedSender;
} = {}) {
  const resolve = dependencies.resolve ?? resolvePublicAddresses;
  const send = dependencies.send ?? makePinnedSender();
  async function resolveSafe(target: URL) {
    assertSafeDestination(target);
    let addresses: ResolvedAddress[];
    try {
      addresses = await resolve(normalizedHostname(target));
    } catch (error) {
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError("NETWORK_ERROR", "The destination hostname could not be resolved.", true);
    }
    if (addresses.length === 0 || addresses.some((record) => !isPublicAddress(record.address))) {
      throw new ConnectorError("SSRF_BLOCKED", "The destination resolves to a restricted network address.", false);
    }
    return addresses;
  }
  return {
    async validate(targetValue: string | URL) {
      let target: URL;
      try {
        target = new URL(targetValue);
        assertSafeDestination(target);
      } catch (error) {
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError("INVALID_MAPPING", "The destination URL is invalid.", false);
      }
      await resolveSafe(target);
    },
    async request(targetValue: string | URL, options: SafeHttpRequestOptions): Promise<SafeHttpResponse> {
      let target: URL;
      try {
        target = new URL(targetValue);
        assertSafeDestination(target);
        validateHeaders(options.headers);
      } catch (error) {
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError("INVALID_MAPPING", "The destination URL is invalid.", false);
      }

      const timeoutMs = options.timeoutMs ?? 10_000;
      const maxResponseBytes = options.maxResponseBytes ?? 64 * 1024;
      const maxRedirects = options.maxRedirects ?? 3;
      const originalOrigin = target.origin;
      for (let redirects = 0; ; redirects += 1) {
        const addresses = await resolveSafe(target);
        let response: SafeHttpResponse;
        try {
          response = await send(target, addresses[0], {
            method: options.method,
            headers: options.headers,
            body: options.body,
            timeoutMs,
            maxResponseBytes,
          });
        } catch (error) {
          if (error instanceof ConnectorError) throw error;
          throw new ConnectorError("NETWORK_ERROR", "The destination could not be reached.", true);
        }
        if (Buffer.byteLength(response.body) > maxResponseBytes) {
          throw new ConnectorError("RESPONSE_TOO_LARGE", "The destination response exceeded the size limit.", false);
        }
        const location = response.headers.location;
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
        if (redirects >= maxRedirects) {
          throw new ConnectorError("DESTINATION_REJECTED", "The destination exceeded the redirect limit.", false);
        }
        const nextTarget = new URL(location, target);
        assertSafeDestination(nextTarget);
        if (nextTarget.origin !== originalOrigin) {
          throw new ConnectorError("SSRF_BLOCKED", "Cross-origin redirects are not allowed.", false);
        }
        target = nextTarget;
      }
    },
  };
}

export const safeHttpClient = createSafeHttpClient();
