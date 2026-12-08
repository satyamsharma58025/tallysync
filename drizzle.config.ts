import "dotenv/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_ADMIN_URL ?? "postgres://docflow_admin:local-admin-change-me@localhost:5432/docflow",
  },
});
