CREATE TABLE "lookup_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"lookup_table_id" uuid NOT NULL,
	"key" varchar(500) NOT NULL,
	"value" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lookup_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "lookup_tables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lookup_tables" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lookup_entries" ADD CONSTRAINT "lookup_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lookup_entries" ADD CONSTRAINT "lookup_entries_tenant_table_fk" FOREIGN KEY ("tenant_id","lookup_table_id") REFERENCES "public"."lookup_tables"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lookup_tables" ADD CONSTRAINT "lookup_tables_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lookup_entries_tenant_table_key_idx" ON "lookup_entries" USING btree ("tenant_id","lookup_table_id","key");--> statement-breakpoint
CREATE INDEX "lookup_entries_tenant_table_idx" ON "lookup_entries" USING btree ("tenant_id","lookup_table_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lookup_tables_tenant_id_id_idx" ON "lookup_tables" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "lookup_tables_tenant_name_idx" ON "lookup_tables" USING btree ("tenant_id","name");--> statement-breakpoint
ALTER TABLE "lookup_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lookup_tables" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "lookup_tables", "lookup_entries" TO docflow_app;--> statement-breakpoint
CREATE POLICY "lookup_entries_tenant_isolation" ON "lookup_entries" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);--> statement-breakpoint
CREATE POLICY "lookup_tables_tenant_isolation" ON "lookup_tables" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);