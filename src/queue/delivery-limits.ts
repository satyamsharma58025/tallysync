import { randomUUID } from "node:crypto";
import { getRedisConnection } from "./connection";

const LEASE_MS = 120_000;
const HEARTBEAT_MS = 30_000;
const WINDOW_MS = 60_000;

const acquireScript = `
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local concurrency = tonumber(ARGV[3])
local token = ARGV[4]
local lease = tonumber(ARGV[5])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - window)
local activeCount = redis.call('ZCARD', KEYS[1])
local rateCount = redis.call('ZCARD', KEYS[2])
if activeCount >= concurrency then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.max(1, tonumber(oldest[2]) - now)
end
if rateCount >= tonumber(ARGV[6]) then
  local oldest = redis.call('ZRANGE', KEYS[2], 0, 0, 'WITHSCORES')
  return math.max(1, tonumber(oldest[2]) + window - now)
end
redis.call('ZADD', KEYS[1], now + lease, token)
redis.call('ZADD', KEYS[2], now, token)
redis.call('PEXPIRE', KEYS[1], lease * 2)
redis.call('PEXPIRE', KEYS[2], window * 2)
return 0
`;

const heartbeatScript = `
if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], tonumber(ARGV[2]) + tonumber(ARGV[3]), ARGV[1])
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 2)
end
return 1
`;

const releaseScript = `
redis.call('ZREM', KEYS[1], ARGV[1])
return 1
`;

export interface ConnectionDeliveryLimits {
  maxConcurrent: number;
  rateLimitPerMinute: number;
}

export async function withConnectionDeliveryLimit<T>(
  tenantId: string,
  connectionId: string,
  limits: ConnectionDeliveryLimits,
  callback: () => Promise<T>,
) {
  const redis = getRedisConnection();
  const keyPrefix = `delivery-limits:${tenantId}:${connectionId}`;
  const activeKey = `${keyPrefix}:active`;
  const rateKey = `${keyPrefix}:rate`;
  const token = randomUUID();

  while (true) {
    const waitMs = Number(await redis.eval(
      acquireScript,
      2,
      activeKey,
      rateKey,
      Date.now(),
      WINDOW_MS,
      limits.maxConcurrent,
      token,
      LEASE_MS,
      limits.rateLimitPerMinute,
    ));
    if (waitMs <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 1_000)));
  }

  const heartbeat = setInterval(() => {
    void redis.eval(heartbeatScript, 1, activeKey, token, Date.now(), LEASE_MS)
      .catch((error: unknown) => console.error("Unable to renew connector delivery slot.", error));
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    return await callback();
  } finally {
    clearInterval(heartbeat);
    await redis.eval(releaseScript, 1, activeKey, token);
  }
}
