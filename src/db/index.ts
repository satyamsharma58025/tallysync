import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

function createDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  const client = globalForDatabase.postgresClient ?? postgres(connectionString, { max: 10 });
  const database = drizzle(client, { schema });
  if (process.env.NODE_ENV !== "production") {
    globalForDatabase.postgresClient = client;
    globalForDatabase.database = database;
  }
  return database;
}

type Database = ReturnType<typeof createDatabase>;
type TenantTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const globalForDatabase = globalThis as typeof globalThis & {
  postgresClient?: ReturnType<typeof postgres>;
  database?: Database;
};

let databaseInstance: Database | undefined;

export function getDatabase(): Database {
  databaseInstance ??= globalForDatabase.database ?? createDatabase();
  return databaseInstance;
}

export async function withTenant<T>(
  tenantId: string,
  callback: (transaction: TenantTransaction) => Promise<T>,
): Promise<T> {
  return getDatabase().transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return callback(transaction);
  });
}

export async function withApiKeyLookup<T>(
  tokenHash: string,
  callback: (transaction: TenantTransaction) => Promise<T>,
): Promise<T> {
  return getDatabase().transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true)`);
    await transaction.execute(sql`select set_config('app.api_key_hash', ${tokenHash}, true)`);
    return callback(transaction);
  });
}

export async function withEmailInboxLookup<T>(
  emailAddress: string,
  callback: (transaction: TenantTransaction) => Promise<T>,
): Promise<T> {
  return getDatabase().transaction(async (transaction) => {
    await transaction.execute(sql`select set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true)`);
    await transaction.execute(sql`select set_config('app.inbound_email_address', ${emailAddress}, true)`);
    return callback(transaction);
  });
}
