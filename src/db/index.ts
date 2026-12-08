import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDatabase = globalThis as typeof globalThis & {
  postgresClient?: ReturnType<typeof postgres>;
};

function createDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  return drizzle(postgres(connectionString, { max: 10 }), { schema });
}

const client = globalForDatabase.postgresClient ?? createDatabase().$client;
if (process.env.NODE_ENV !== "production") globalForDatabase.postgresClient = client;

export const db = drizzle(client, { schema });
export type Database = typeof db;
type TenantTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function withTenant<T>(
  tenantId: string,
  callback: (transaction: TenantTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return callback(transaction);
  });
}
