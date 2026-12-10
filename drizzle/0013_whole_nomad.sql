ALTER TABLE "documents" ADD COLUMN "parent_document_id" uuid;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "page_start" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "page_end" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_tenant_id_id_idx" ON "documents" USING btree ("tenant_id","id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_parent_tenant_fk" FOREIGN KEY ("tenant_id","parent_document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "documents_tenant_parent_idx" ON "documents" USING btree ("tenant_id","parent_document_id");--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_split_range_check" CHECK (
    (parent_document_id is null and page_start is null and page_end is null)
    or (parent_document_id is not null and page_start is not null and page_end is not null
      and page_start >= 1 and page_end >= page_start)
  );