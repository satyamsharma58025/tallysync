DROP INDEX "extraction_runs_tenant_document_template_idx";--> statement-breakpoint
ALTER TABLE "extraction_runs" ADD COLUMN "template_version" integer;--> statement-breakpoint
UPDATE "extraction_runs" AS runs SET "template_version" = templates."version"
FROM "templates" WHERE runs."template_id" = templates."id";--> statement-breakpoint
ALTER TABLE "extraction_runs" ALTER COLUMN "template_version" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_runs_tenant_document_template_version_idx" ON "extraction_runs" USING btree ("tenant_id","document_id","template_id","template_version");