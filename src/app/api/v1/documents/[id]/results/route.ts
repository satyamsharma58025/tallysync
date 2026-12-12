import { and, asc, desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { documents, extractedFields, extractionRuns, templates } from "@/db/schema";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    const key = await authenticateApiKey(request, "results:read");
    const { id } = await params;
    if (!z.uuid().safeParse(id).success) return Response.json({ error: "Document not found." }, { status: 404 });
    const format = new URL(request.url).searchParams.get("format") ?? "json";
    if (format !== "json" && format !== "csv") {
      return Response.json({ error: "Result format must be json or csv." }, { status: 400 });
    }
    const result = await withTenant(key.tenantId, async (tx) => {
      const [run] = await tx.select({
        id: extractionRuns.id,
        status: extractionRuns.status,
        templateKey: templates.key,
      }).from(extractionRuns)
        .innerJoin(documents, and(
          eq(documents.id, extractionRuns.documentId),
          eq(documents.tenantId, extractionRuns.tenantId),
        ))
        .innerJoin(templates, eq(templates.id, extractionRuns.templateId))
        .where(and(
          eq(extractionRuns.documentId, id),
          eq(extractionRuns.tenantId, key.tenantId),
        ))
        .orderBy(desc(extractionRuns.createdAt))
        .limit(1);
      if (!run) return null;
      const fields = await tx.select({
        path: extractedFields.path,
        value: extractedFields.value,
        confidence: extractedFields.confidence,
        page: extractedFields.page,
        sourceText: extractedFields.sourceText,
      }).from(extractedFields).where(and(
        eq(extractedFields.runId, run.id),
        eq(extractedFields.tenantId, key.tenantId),
      )).orderBy(asc(extractedFields.path));
      return { run, fields };
    });
    if (!result) return Response.json({ error: "Extraction results are not available." }, { status: 404 });
    if (format === "csv") {
      const cell = (value: unknown) => {
        let text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
        if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
        return `"${text.replaceAll('"', '""')}"`;
      };
      const body = [
        `${cell("path")},${cell("value")},${cell("confidence")},${cell("page")},${cell("sourceText")}`,
        ...result.fields.map((field) => [
          cell(field.path),
          cell(field.value),
          cell(field.confidence === null ? "" : Number(field.confidence)),
          cell(field.page ?? ""),
          cell(field.sourceText ?? ""),
        ].join(",")),
      ].join("\r\n");
      return new Response(body, {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="document-${id}-results.csv"`,
          "cache-control": "no-store",
        },
      });
    }
    return Response.json({
      documentId: id,
      runId: result.run.id,
      template: result.run.templateKey,
      status: result.run.status,
      fields: result.fields.map((field) => ({
        ...field,
        confidence: field.confidence === null ? null : Number(field.confidence),
      })),
    });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
