import ExcelJS from "exceljs";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractedFields, extractionRuns, templates } from "@/db/schema";
import { restoreExtractedData } from "@/extraction/field-values";
import { documentIdSchema } from "@/storage/upload-validation";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;
const formatSchema = z.enum(["json", "csv", "xlsx"]);

function fieldDisplayValue(value: unknown) {
  if (typeof value === "string") return value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

function csvCell(value: unknown) {
  let text = fieldDisplayValue(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function downloadName(name: string, format: string) {
  const stem = name.replace(/\.[^.]+$/, "").replace(/[^\x20-\x7e"\\/]/g, "_").slice(0, 180);
  return `${stem || "extraction"}.${format}`;
}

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
    const filename = downloadName(context.documentName, format.data);
    const headers = {
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    };

    if (format.data === "json") {
      return Response.json({
        document: context.documentName,
        template: { key: context.templateKey, version: context.templateVersion },
        data: restoreExtractedData(fields),
      }, { headers });
    }

    if (format.data === "csv") {
      const csv = [
        `${csvCell("path")},${csvCell("value")}`,
        ...fields.map((field) => `${csvCell(field.path)},${csvCell(field.value)}`),
      ].join("\r\n");
      return new Response(csv, {
        headers: {
          ...headers,
          "Content-Type": "text/csv; charset=utf-8",
        },
      });
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Approved extraction");
    worksheet.columns = [
      { header: "Path", key: "path", width: 40 },
      { header: "Value", key: "value", width: 60 },
    ];
    for (const field of fields) {
      worksheet.addRow({ path: field.path, value: fieldDisplayValue(field.value) });
    }
    const bytes = await workbook.xlsx.writeBuffer();
    return new Response(Buffer.from(bytes), {
      headers: {
        ...headers,
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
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
