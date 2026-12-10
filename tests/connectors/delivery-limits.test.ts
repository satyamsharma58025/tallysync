import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { closeRedisConnection, getRedisConnection } from "../../src/queue/connection";
import { withConnectionDeliveryLimit } from "../../src/queue/delivery-limits";

describe.skipIf(!process.env.REDIS_URL)("per-connection delivery limits", () => {
  it("enforces distributed connection concurrency while releasing slots", async () => {
    const tenantId = randomUUID();
    const connectionId = randomUUID();
    const prefix = `delivery-limits:${tenantId}:${connectionId}`;
    let active = 0;
    let peak = 0;
    try {
      await Promise.all(Array.from({ length: 8 }, () => withConnectionDeliveryLimit(
        tenantId,
        connectionId,
        { maxConcurrent: 2, rateLimitPerMinute: 60 },
        async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 20));
          active -= 1;
        },
      )));
      expect(peak).toBe(2);
      expect(await getRedisConnection().zcard(`${prefix}:active`)).toBe(0);
    } finally {
      await getRedisConnection().del(`${prefix}:active`, `${prefix}:rate`);
      await closeRedisConnection();
    }
  });
});
