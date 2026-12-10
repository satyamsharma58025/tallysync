ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_run_id_extraction_runs_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_connection_id_connections_id_fk";
--> statement-breakpoint
ALTER TABLE "deliveries" DROP CONSTRAINT "deliveries_mapping_id_mappings_id_fk";
--> statement-breakpoint
ALTER TABLE "delivery_events" DROP CONSTRAINT "delivery_events_delivery_id_deliveries_id_fk";
--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_tenant_id_id_idx" ON "deliveries" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_tenant_id_id_idx" ON "extraction_runs" USING btree ("tenant_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "mappings_tenant_id_id_idx" ON "mappings" USING btree ("tenant_id","id");--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_tenant_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."extraction_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_tenant_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."connections"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_tenant_mapping_fk" FOREIGN KEY ("tenant_id","mapping_id") REFERENCES "public"."mappings"("tenant_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_tenant_delivery_fk" FOREIGN KEY ("tenant_id","delivery_id") REFERENCES "public"."deliveries"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mappings" ADD CONSTRAINT "mappings_tenant_connection_fk" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."connections"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint