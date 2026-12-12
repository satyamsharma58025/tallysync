import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { apiKeys } from "@/db/schema";
import { withApiKeyLookup, withTenant } from "@/db";
import { getRedisConnection } from "@/queue/connection";

export class ApiKeyError extends Error {
  constructor(
    public readonly status: 401 | 403 | 429 | 503,
    message: string,
  ) {
    super(message);
    this.name = "ApiKeyError";
  }
}

export async function authenticateApiKey(request: Request, scope: string) {
  const authorization = request.headers.get("authorization");
  const match = authorization?.match(/^Bearer (ts_live_[A-Za-z0-9_-]{43})$/);
  if (!match) throw new ApiKeyError(401, "A valid bearer API key is required.");

  const tokenHash = createHash("sha256").update(match[1]).digest("hex");
  const [key] = await withApiKeyLookup(tokenHash, (tx) =>
    tx.select({
      id: apiKeys.id,
      tenantId: apiKeys.tenantId,
      scopes: apiKeys.scopes,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
    }).from(apiKeys).where(eq(apiKeys.tokenHash, tokenHash)).limit(1),
  );
  const now = new Date();
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt <= now)) {
    throw new ApiKeyError(401, "The API key is invalid, expired or revoked.");
  }
  if (!key.scopes.includes(scope)) {
    throw new ApiKeyError(403, `This API key does not have the ${scope} scope.`);
  }

  let count: number;
  try {
    count = Number(await getRedisConnection().eval(
      "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; return n",
      1,
      `api-key-rate:${key.id}:${Math.floor(now.getTime() / 60_000)}`,
      60,
    ));
  } catch (error) {
    console.error("API key rate limiter is unavailable.", error);
    throw new ApiKeyError(503, "API authentication is temporarily unavailable.");
  }
  if (count > 60) throw new ApiKeyError(429, "API key rate limit exceeded; retry in one minute.");

  const forwardedIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = request.headers.get("x-real-ip") ?? forwardedIp ?? null;
  await withTenant(key.tenantId, (tx) =>
    tx.update(apiKeys).set({ lastUsedAt: now, lastUsedIp: ip?.slice(0, 45) ?? null })
      .where(and(eq(apiKeys.id, key.id), isNull(apiKeys.revokedAt))),
  );
  return { id: key.id, tenantId: key.tenantId, scopes: key.scopes };
}

export function apiKeyErrorResponse(error: unknown) {
  if (error instanceof ApiKeyError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  console.error("Public API request failed.", error);
  return Response.json({ error: "Public API request failed." }, { status: 500 });
}
