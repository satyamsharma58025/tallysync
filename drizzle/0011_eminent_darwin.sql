CREATE TABLE "template_examples" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"template_version" integer NOT NULL,
	"source_hash" varchar(64) NOT NULL,
	"source_text" text NOT NULL,
	"expected_output" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "template_examples" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "template_examples" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "template_examples" ADD CONSTRAINT "template_examples_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "template_examples" ADD CONSTRAINT "template_examples_template_id_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "template_examples_tenant_template_version_hash_idx" ON "template_examples" USING btree ("tenant_id","template_id","template_version","source_hash");--> statement-breakpoint
CREATE INDEX "template_examples_tenant_template_created_idx" ON "template_examples" USING btree ("tenant_id","template_id","template_version","created_at");--> statement-breakpoint
CREATE POLICY "template_examples_tenant_isolation" ON "template_examples" AS PERMISSIVE FOR ALL TO "docflow_app" USING (tenant_id = current_setting('app.tenant_id', true)::uuid) WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);