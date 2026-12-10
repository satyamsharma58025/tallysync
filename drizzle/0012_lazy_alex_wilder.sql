ALTER TABLE "template_examples" DROP CONSTRAINT "template_examples_template_id_templates_id_fk";
--> statement-breakpoint
CREATE UNIQUE INDEX "templates_tenant_id_id_idx" ON "templates" USING btree ("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "template_examples" ADD CONSTRAINT "template_examples_tenant_template_fk" FOREIGN KEY ("tenant_id","template_id") REFERENCES "public"."templates"("tenant_id","id") ON DELETE cascade ON UPDATE no action;