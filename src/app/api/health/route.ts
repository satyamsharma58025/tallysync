import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { getDatabase } from "@/db";
import { getRedisConnection } from "@/queue/connection";
import { checkObjectStorage } from "@/storage/s3";

async function check(name: string, operation: () => Promise<unknown>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error(`${name} health check timed out.`)), 3_000);
    });
    await Promise.race([operation(), timedOut]);
    return true;
  } catch (error) {
    console.error(`Health check failed for ${name}.`, error);
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

export async function GET() {
  await connection();
  return checkHealth();
}

async function checkHealth() {
  const [database, redis, storage] = await Promise.all([
    check("database", () => getDatabase().execute(sql`select 1`)),
    check("redis", async () => {
      const response = await getRedisConnection().ping();
      if (response !== "PONG") throw new Error("Unexpected Redis health response.");
    }),
    check("storage", checkObjectStorage),
  ]);
  const checks = { database, redis, storage };
  const healthy = Object.values(checks).every(Boolean);
  return Response.json({
    status: healthy ? "ok" : "unhealthy",
    service: "document-platform",
    checks,
  }, { status: healthy ? 200 : 503 });
}
