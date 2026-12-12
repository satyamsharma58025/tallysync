import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  boolean,
  integer,
  index,
  jsonb,
  numeric,
  check,
  foreignKey,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { EncryptedSecret, WrappedDataKey } from "../connectors/secrets";

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: varchar("name", { length: 160 }).notNull(),
  slug: varchar("slug", { length: 160 }).notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, () => [
  pgPolicy("tenants_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const users = pgTable("users", {
  id: text("id").primaryKey().$defaultFn(() => randomUUID()),
  name: text("name"),
  email: varchar("email", { length: 320 }).unique(),
  emailVerified: timestamp("email_verified", { withTimezone: true }),
  image: text("image"),
  defaultTenantId: uuid("default_tenant_id").references(() => tenants.id, { onDelete: "set null" }),
});

export const accounts = pgTable("accounts", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: varchar("type", { length: 32 }).notNull(),
  provider: varchar("provider", { length: 128 }).notNull(),
  providerAccountId: text("provider_account_id").notNull(),
  refresh_token: text("refresh_token"),
  access_token: text("access_token"),
  expires_at: integer("expires_at"),
  token_type: text("token_type"),
  scope: text("scope"),
  id_token: text("id_token"),
  session_state: text("session_state"),
}, (table) => [
  primaryKey({ columns: [table.provider, table.providerAccountId] }),
  index("accounts_user_id_idx").on(table.userId),
]);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
}, (table) => [index("sessions_user_id_idx").on(table.userId)]);

export const verificationTokens = pgTable("verification_tokens", {
  identifier: text("identifier").notNull(),
  token: text("token").notNull().unique(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
}, (table) => [primaryKey({ columns: [table.identifier, table.token] })]);

export const memberships = pgTable("memberships", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  role: varchar("role", { length: 24 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.tenantId] }),
  index("memberships_tenant_id_idx").on(table.tenantId),
  pgPolicy("memberships_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 120 }).notNull(),
  prefix: varchar("prefix", { length: 48 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  scopes: text("scopes").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  lastUsedIp: varchar("last_used_ip", { length: 45 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  index("api_keys_tenant_created_idx").on(table.tenantId, table.createdAt),
  pgPolicy("api_keys_tenant_read", {
    to: "docflow_app",
    for: "select",
    using: sql`
      tenant_id = current_setting('app.tenant_id', true)::uuid
      or token_hash = current_setting('app.api_key_hash', true)
    `,
  }),
  pgPolicy("api_keys_tenant_write", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const emailInboxes = pgTable("email_inboxes", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  address: varchar("address", { length: 320 }).notNull().unique(),
  allowedSenders: text("allowed_senders").array().notNull().default([]),
  provider: varchar("provider", { length: 16 }).$type<"webhook" | "imap">().notNull().default("webhook"),
  encryptedCredentials: jsonb("encrypted_credentials")
    .$type<Record<string, EncryptedSecret>>().notNull().default({}),
  replyWithStatus: boolean("reply_with_status").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("email_inboxes_tenant_id_id_idx").on(table.tenantId, table.id),
  check("email_inboxes_provider_check", sql`${table.provider} in ('webhook', 'imap')`),
  check("email_inboxes_imap_credentials_check", sql`
    ${table.provider} <> 'imap' or ${table.encryptedCredentials} <> '{}'::jsonb
  `),
  pgPolicy("email_inboxes_tenant_read", {
    to: "docflow_app",
    for: "select",
    using: sql`
      tenant_id = current_setting('app.tenant_id', true)::uuid
      or address = current_setting('app.inbound_email_address', true)
    `,
  }),
  pgPolicy("email_inboxes_tenant_write", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const inboundEmailEvents = pgTable("inbound_email_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  inboxId: uuid("inbox_id").notNull(),
  providerMessageId: varchar("provider_message_id", { length: 512 }).notNull(),
  sender: varchar("sender", { length: 320 }).notNull(),
  rawStorageKey: text("raw_storage_key").notNull(),
  rawSha256: varchar("raw_sha256", { length: 64 }).notNull(),
  status: varchar("status", { length: 24 }).notNull(),
  attachmentResults: jsonb("attachment_results").notNull().default([]),
  errorCode: varchar("error_code", { length: 120 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex("inbound_email_tenant_message_id_idx").on(table.tenantId, table.providerMessageId),
  index("inbound_email_tenant_expires_idx").on(table.tenantId, table.expiresAt),
  foreignKey({
    name: "inbound_email_tenant_inbox_fk",
    columns: [table.tenantId, table.inboxId],
    foreignColumns: [emailInboxes.tenantId, emailInboxes.id],
  }).onDelete("cascade"),
  pgPolicy("inbound_email_events_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const invitations = pgTable("invitations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 320 }).notNull(),
  role: varchar("role", { length: 24 }).notNull(),
  tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("invitations_tenant_id_idx").on(table.tenantId),
  pgPolicy("invitations_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  parentDocumentId: uuid("parent_document_id"),
  pageStart: integer("page_start"),
  pageEnd: integer("page_end"),
  name: text("name").notNull(),
  status: varchar("status", { length: 32 }).notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: varchar("sha256", { length: 64 }).notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("documents_tenant_hash_idx").on(table.tenantId, table.sha256),
  uniqueIndex("documents_tenant_id_id_idx").on(table.tenantId, table.id),
  index("documents_tenant_created_idx").on(table.tenantId, table.createdAt),
  index("documents_tenant_parent_idx").on(table.tenantId, table.parentDocumentId),
  foreignKey({
    name: "documents_parent_tenant_fk",
    columns: [table.tenantId, table.parentDocumentId],
    foreignColumns: [table.tenantId, table.id],
  }).onDelete("cascade"),
  check("documents_split_range_check", sql`
    (parent_document_id is null and page_start is null and page_end is null)
    or (parent_document_id is not null and page_start is not null and page_end is not null
      and page_start >= 1 and page_end >= page_start)
  `),
  pgPolicy("documents_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const templates = pgTable("templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  key: varchar("key", { length: 120 }).notNull(),
  version: integer("version").notNull(),
  sourceTemplateVersion: integer("source_template_version"),
  jsonSchema: jsonb("json_schema").notNull(),
  rules: jsonb("rules").notNull().default([]),
  status: varchar("status", { length: 24 }).notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("templates_scope_key_version_idx").on(
    sql`coalesce(${table.tenantId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
    table.key,
    table.version,
  ),
  uniqueIndex("templates_tenant_id_id_idx").on(table.tenantId, table.id),
  pgPolicy("templates_tenant_read", {
    to: "docflow_app",
    for: "select",
    using: sql`tenant_id is null or tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
  pgPolicy("templates_tenant_write", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const templateExamples = pgTable("template_examples", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  templateId: uuid("template_id").notNull(),
  templateVersion: integer("template_version").notNull(),
  sourceHash: varchar("source_hash", { length: 64 }).notNull(),
  sourceText: text("source_text").notNull(),
  expectedOutput: jsonb("expected_output").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("template_examples_tenant_template_version_hash_idx")
    .on(table.tenantId, table.templateId, table.templateVersion, table.sourceHash),
  index("template_examples_tenant_template_created_idx")
    .on(table.tenantId, table.templateId, table.templateVersion, table.createdAt),
  foreignKey({
    name: "template_examples_tenant_template_fk",
    columns: [table.tenantId, table.templateId],
    foreignColumns: [templates.tenantId, templates.id],
  }).onDelete("cascade"),
  pgPolicy("template_examples_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const extractionRuns = pgTable("extraction_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  documentId: uuid("document_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  templateId: uuid("template_id").notNull().references(() => templates.id, { onDelete: "restrict" }),
  templateVersion: integer("template_version").notNull(),
  provider: varchar("provider", { length: 80 }).notNull(),
  model: varchar("model", { length: 120 }).notNull(),
  promptVersion: varchar("prompt_version", { length: 80 }).notNull(),
  status: varchar("status", { length: 24 }).notNull(),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  cost: numeric("cost", { precision: 12, scale: 6 }),
  latencyMs: integer("latency_ms"),
  error: text("error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("extraction_runs_tenant_document_template_version_idx")
    .on(table.tenantId, table.documentId, table.templateId, table.templateVersion),
  uniqueIndex("extraction_runs_tenant_id_id_idx").on(table.tenantId, table.id),
  index("extraction_runs_tenant_document_created_idx").on(table.tenantId, table.documentId, table.createdAt),
  pgPolicy("extraction_runs_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const extractedFields = pgTable("extracted_fields", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  runId: uuid("run_id").notNull().references(() => extractionRuns.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  value: jsonb("value").notNull(),
  confidence: numeric("confidence", { precision: 5, scale: 4 }),
  page: integer("page"),
  bbox: jsonb("bbox"),
  sourceText: text("source_text"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("extracted_fields_tenant_run_path_idx").on(table.tenantId, table.runId, table.path),
  pgPolicy("extracted_fields_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const reviews = pgTable("reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  runId: uuid("run_id").notNull().references(() => extractionRuns.id, { onDelete: "cascade" }),
  reviewer: text("reviewer").notNull().references(() => users.id, { onDelete: "restrict" }),
  status: varchar("status", { length: 24 }).notNull(),
  corrections: jsonb("corrections").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("reviews_tenant_run_created_idx").on(table.tenantId, table.runId, table.createdAt),
  pgPolicy("reviews_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const auditEvents = pgTable("audit_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  actor: text("actor"),
  action: varchar("action", { length: 120 }).notNull(),
  entityType: varchar("entity_type", { length: 80 }).notNull(),
  entityId: text("entity_id").notNull(),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("audit_events_tenant_created_idx").on(table.tenantId, table.createdAt),
  pgPolicy("audit_events_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const connections = pgTable("connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  connectorId: varchar("connector_id", { length: 120 }).notNull(),
  name: varchar("name", { length: 160 }).notNull(),
  config: jsonb("config").notNull().default({}),
  encryptedSecrets: jsonb("encrypted_secrets").$type<Record<string, EncryptedSecret>>().notNull().default({}),
  status: varchar("status", { length: 24 }).notNull().default("active"),
  lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  circuitOpenUntil: timestamp("circuit_open_until", { withTimezone: true }),
  maxConcurrent: integer("max_concurrent").notNull().default(2),
  rateLimitPerMinute: integer("rate_limit_per_minute").notNull().default(60),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("connections_tenant_id_id_idx").on(table.tenantId, table.id),
  index("connections_tenant_status_idx").on(table.tenantId, table.status),
  check("connections_max_concurrent_check", sql`${table.maxConcurrent} > 0`),
  check("connections_rate_limit_check", sql`${table.rateLimitPerMinute} > 0`),
  pgPolicy("connections_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const folderWatches = pgTable("folder_watches", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").notNull(),
  provider: varchar("provider", { length: 24 }).$type<"google_drive" | "onedrive">().notNull(),
  folderId: text("folder_id").notNull(),
  folderName: varchar("folder_name", { length: 240 }).notNull(),
  templateKey: varchar("template_key", { length: 120 }).notNull().default("auto"),
  templateVersion: integer("template_version"),
  status: varchar("status", { length: 32 })
    .$type<"active" | "paused" | "reauthorization_required" | "disconnected">()
    .notNull()
    .default("active"),
  lastPolledAt: timestamp("last_polled_at", { withTimezone: true }),
  lastErrorCode: varchar("last_error_code", { length: 120 }),
  lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("folder_watches_tenant_id_id_idx").on(table.tenantId, table.id),
  uniqueIndex("folder_watches_tenant_connection_folder_idx")
    .on(table.tenantId, table.connectionId, table.folderId),
  index("folder_watches_tenant_status_idx").on(table.tenantId, table.status),
  foreignKey({
    name: "folder_watches_tenant_connection_fk",
    columns: [table.tenantId, table.connectionId],
    foreignColumns: [connections.tenantId, connections.id],
  }).onDelete("cascade"),
  check("folder_watches_provider_check", sql`${table.provider} in ('google_drive', 'onedrive')`),
  check("folder_watches_status_check", sql`${table.status} in ('active', 'paused', 'reauthorization_required', 'disconnected')`),
  check("folder_watches_template_version_check", sql`
    (${table.templateKey} = 'auto' and ${table.templateVersion} is null)
    or (${table.templateKey} <> 'auto' and (${table.templateVersion} is null or ${table.templateVersion} > 0))
  `),
  pgPolicy("folder_watches_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const tenantDataKeys = pgTable("tenant_data_keys", {
  tenantId: uuid("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  wrappedKey: jsonb("wrapped_key").$type<WrappedDataKey>().notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, () => [
  pgPolicy("tenant_data_keys_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const lookupTables = pgTable("lookup_tables", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 120 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("lookup_tables_tenant_id_id_idx").on(table.tenantId, table.id),
  uniqueIndex("lookup_tables_tenant_name_idx").on(table.tenantId, table.name),
  pgPolicy("lookup_tables_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const lookupEntries = pgTable("lookup_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  lookupTableId: uuid("lookup_table_id").notNull(),
  key: varchar("key", { length: 500 }).notNull(),
  value: jsonb("value").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("lookup_entries_tenant_table_key_idx")
    .on(table.tenantId, table.lookupTableId, table.key),
  index("lookup_entries_tenant_table_idx").on(table.tenantId, table.lookupTableId),
  foreignKey({
    name: "lookup_entries_tenant_table_fk",
    columns: [table.tenantId, table.lookupTableId],
    foreignColumns: [lookupTables.tenantId, lookupTables.id],
  }).onDelete("cascade"),
  pgPolicy("lookup_entries_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const mappings = pgTable("mappings", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  templateId: uuid("template_id").notNull().references(() => templates.id, { onDelete: "restrict" }),
  templateVersion: integer("template_version").notNull(),
  connectionId: uuid("connection_id").notNull().references(() => connections.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  rules: jsonb("rules").notNull().default([]),
  status: varchar("status", { length: 24 }).notNull().default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("mappings_tenant_template_connection_version_idx").on(
    table.tenantId,
    table.templateId,
    table.templateVersion,
    table.connectionId,
    table.version,
  ),
  uniqueIndex("mappings_tenant_id_id_idx").on(table.tenantId, table.id),
  index("mappings_tenant_connection_status_idx").on(table.tenantId, table.connectionId, table.status),
  uniqueIndex("mappings_one_active_version_idx")
    .on(table.tenantId, table.connectionId, table.templateId, table.templateVersion)
    .where(sql`${table.status} = 'active'`),
  foreignKey({
    name: "mappings_tenant_connection_fk",
    columns: [table.tenantId, table.connectionId],
    foreignColumns: [connections.tenantId, connections.id],
  }).onDelete("cascade"),
  pgPolicy("mappings_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const deliveries = pgTable("deliveries", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  runId: uuid("run_id").notNull(),
  connectionId: uuid("connection_id").notNull(),
  mappingId: uuid("mapping_id").notNull(),
  mappingVersion: integer("mapping_version").notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
  status: varchar("status", { length: 24 }).$type<"queued" | "sending" | "delivered" | "failed" | "dead">().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  requestSnapshot: jsonb("request_snapshot"),
  responseSnapshot: jsonb("response_snapshot"),
  errorCode: varchar("error_code", { length: 120 }),
  errorMessage: text("error_message"),
  nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("deliveries_tenant_id_id_idx").on(table.tenantId, table.id),
  uniqueIndex("deliveries_tenant_idempotency_idx").on(table.tenantId, table.idempotencyKey),
  uniqueIndex("deliveries_tenant_run_connection_mapping_version_idx").on(
    table.tenantId,
    table.runId,
    table.connectionId,
    table.mappingVersion,
  ),
  index("deliveries_tenant_status_retry_idx").on(table.tenantId, table.status, table.nextRetryAt),
  foreignKey({
    name: "deliveries_tenant_run_fk",
    columns: [table.tenantId, table.runId],
    foreignColumns: [extractionRuns.tenantId, extractionRuns.id],
  }).onDelete("cascade"),
  foreignKey({
    name: "deliveries_tenant_connection_fk",
    columns: [table.tenantId, table.connectionId],
    foreignColumns: [connections.tenantId, connections.id],
  }).onDelete("cascade"),
  foreignKey({
    name: "deliveries_tenant_mapping_fk",
    columns: [table.tenantId, table.mappingId],
    foreignColumns: [mappings.tenantId, mappings.id],
  }).onDelete("restrict"),
  check("deliveries_status_check", sql`${table.status} in ('queued', 'sending', 'delivered', 'failed', 'dead')`),
  pgPolicy("deliveries_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();

export const deliveryEvents = pgTable("delivery_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  deliveryId: uuid("delivery_id").notNull(),
  attempt: integer("attempt").notNull(),
  status: varchar("status", { length: 24 }).notNull(),
  requestSnapshot: jsonb("request_snapshot"),
  responseSnapshot: jsonb("response_snapshot"),
  errorCode: varchar("error_code", { length: 120 }),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("delivery_events_tenant_delivery_created_idx").on(table.tenantId, table.deliveryId, table.createdAt),
  foreignKey({
    name: "delivery_events_tenant_delivery_fk",
    columns: [table.tenantId, table.deliveryId],
    foreignColumns: [deliveries.tenantId, deliveries.id],
  }).onDelete("cascade"),
  pgPolicy("delivery_events_tenant_isolation", {
    to: "docflow_app",
    for: "all",
    using: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
    withCheck: sql`tenant_id = current_setting('app.tenant_id', true)::uuid`,
  }),
]).enableRLS();
