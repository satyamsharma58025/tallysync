import Redis from "ioredis";
import { env } from "../env";

let connection: Redis | undefined;

export function getRedisConnection() {
  if (!env.REDIS_URL) {
    throw new Error("REDIS_URL is not configured.");
  }
  if (!connection) {
    connection = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });
    connection.on("error", (error) => console.error("Redis connection error.", error));
  }
  return connection;
}

export async function closeRedisConnection() {
  if (connection && connection.status !== "end") {
    await connection.quit();
    connection = undefined;
  }
}
