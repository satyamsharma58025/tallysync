CREATE TABLE "folder_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider" varchar(24) NOT NULL,
	"folder_id" text NOT NULL,
	"folder_name" varchar(240) NOT NULL,
	"template_key" varchar(120) DEFAULT 'auto' NOT NULL,
	"template_version" integer,
	"status" varchar(32) DEFAULT 'active' NOT NULL,
	"last_polled_at" timestamp with time zone,
	"last_error_code" varchar(120),
	"last_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "folder_watches_provider_check" CHECK ("folder_watches"."provider" in ('google_drive', 'onedrive')),
	CONSTRAINT "folder_watches_status_check" CHECK ("folder_watches"."status" in ('active', 'paused', 'reauthorization_required', 'disconnected')),
	CONSTRAINT "folder_watches_template_version_check" CHECK (
    ("folder_watches"."template_key" = 'auto' and "folder_watches"."template_version" is null)
    or ("folder_watches"."template_key" <> 'auto' and ("folder_watches"."template_version" is null or "folder_watches"."template_version" > 0))
  )
);
--> statement-breakpoint
ALTER TABLE "folder_watches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "folder_watches" ADD CONSTRAINT "folder_watches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_watches" ADD CONSTRAINT "folder_watches_tenant_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."connections"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "folder_watches_tenant_id_id_idx" ON "folder_watches" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "folder_watches_tenant_connection_folder_idx" ON "folder_watches" USING btree ("tenant_id","connection_id","folder_id");--> statement-breakpoint
CREATE INDEX "folder_watches_tenant_status_idx" ON "folder_watches" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE POLICY "folder_watches_tenant_isolation" ON "folder_watches" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
--> statement-breakpoint
ALTER TABLE "folder_watches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "folder_watches" TO docflow_app;