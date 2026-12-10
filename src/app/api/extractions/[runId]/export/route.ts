import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { connectorRegistry } from "@/connectors";
import { withTenant } from "@/db";
import { documents, extractedFields, extractionRuns, templates } from "@/db/schema";
import { restoreExtractedData } from "@/extraction/field-values";
import { documentIdSchema } from "@/storage/upload-validation";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const formatSchema = z.enum(["json", "csv", "xlsx", "xml"]);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  try {
    const actor = await requireRole(...memberRoles);
    const { runId } = await params;
    const parsedId = documentIdSchema.safeParse(runId);
    if (!parsedId.success) return Response.json({ error: "Approved extraction not found." }, { status: 404 });

    const format = formatSchema.safeParse(new URL(request.url).searchParams.get("format"));
    if (!format.success) {
      return Response.json({ error: "Export format must be json, csv, or xlsx." }, { status: 400 });
    }

    const [context] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: extractionRuns.id,
        status: extractionRuns.status,
        documentName: documents.name,
        templateKey: templates.key,
        templateVersion: extractionRuns.templateVersion,
      }).from(extractionRuns)
        .innerJoin(documents, and(
          eq(documents.id, extractionRuns.documentId),
          eq(documents.tenantId, extractionRuns.tenantId),
        ))
        .innerJoin(templates, and(
          eq(templates.id, extractionRuns.templateId),
          eq(templates.version, extractionRuns.templateVersion),
        ))
        .where(and(
          eq(extractionRuns.id, parsedId.data),
          eq(extractionRuns.tenantId, actor.tenantId),
          eq(extractionRuns.status, "approved"),
        ))
        .limit(1),
    );
    if (!context) return Response.json({ error: "Approved extraction not found." }, { status: 404 });

    const fields = await withTenant(actor.tenantId, (tx) =>
      tx.select({ path: extractedFields.path, value: extractedFields.value })
        .from(extractedFields)
        .where(and(
          eq(extractedFields.runId, context.id),
          eq(extractedFields.tenantId, actor.tenantId),
        ))
        .orderBy(asc(extractedFields.path)),
    );
    const connector = await connectorRegistry.get("download");
    if (!connector.renderOutput) throw new Error("Download connector does not support rendered exports.");
    const output = await connector.renderOutput({
      document: context.documentName,
      template: { key: context.templateKey, version: context.templateVersion },
      data: restoreExtractedData(fields),
      fields,
    }, format.data);
    return new Response(output.body, {
      headers: {
        "Content-Disposition": `attachment; filename="${output.filename}"`,
        "Cache-Control": "private, no-store",
        "Content-Type": output.contentType,
      },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to export approved extraction.", error);
    return Response.json({ error: "Unable to export approved extraction." }, { status: 500 });
  }
}
