CREATE TABLE "email_inboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"address" varchar(320) NOT NULL,
	"allowed_senders" text[] DEFAULT '{}' NOT NULL,
	"reply_with_status" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_inboxes_address_unique" UNIQUE("address")
);
--> statement-breakpoint
ALTER TABLE "email_inboxes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "inbound_email_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"inbox_id" uuid NOT NULL,
	"provider_message_id" varchar(512) NOT NULL,
	"sender" varchar(320) NOT NULL,
	"raw_storage_key" text NOT NULL,
	"raw_sha256" varchar(64) NOT NULL,
	"status" varchar(24) NOT NULL,
	"attachment_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" varchar(120),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inbound_email_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "email_inboxes_tenant_id_id_idx" ON "email_inboxes" USING btree ("tenant_id","id");--> statement-breakpoint
ALTER TABLE "email_inboxes" ADD CONSTRAINT "email_inboxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_email_events" ADD CONSTRAINT "inbound_email_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_email_events" ADD CONSTRAINT "inbound_email_tenant_inbox_fk" FOREIGN KEY ("tenant_id","inbox_id") REFERENCES "public"."email_inboxes"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_email_tenant_message_id_idx" ON "inbound_email_events" USING btree ("tenant_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "inbound_email_tenant_expires_idx" ON "inbound_email_events" USING btree ("tenant_id","expires_at");--> statement-breakpoint
CREATE POLICY "email_inboxes_tenant_read" ON "email_inboxes" AS PERMISSIVE FOR SELECT TO "docflow_app" USING (
      tenant_id = current_setting('app.tenant_id', true)::uuid
      or address = current_setting('app.inbound_email_address', true)
    );--> statement-breakpoint
CREATE POLICY "email_inboxes_tenant_write" ON "email_inboxes" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);--> statement-breakpoint
CREATE POLICY "inbound_email_events_tenant_isolation" ON "inbound_email_events" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
--> statement-breakpoint
ALTER TABLE "email_inboxes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inbound_email_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "email_inboxes", "inbound_email_events" TO docflow_app;