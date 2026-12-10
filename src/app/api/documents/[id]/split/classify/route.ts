import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { and, eq, isNull, or } from "drizzle-orm";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, templates } from "@/db/schema";
import { classifyPagesAndProposeRanges } from "@/documents/page-classifier";
import { PdfSplitError } from "@/documents/pdf-split";
import {
  cacheClassification,
  classificationCacheKey,
  getCachedClassification,
} from "@/extraction/classification-cache";
import { classifyDocumentAmongTemplates } from "@/extraction/classifier";
import { preprocessDocument } from "@/extraction/preprocess";
import { ClaudeExtractionProvider } from "@/extraction/providers/claude";
import type { ExtractionTemplate, PreprocessedDocument } from "@/extraction/types";
import { getObjectStorage } from "@/storage/s3";

type RouteContext = { params: Promise<{ id: string }> };
const allowedRoles = ["owner", "admin", "reviewer", "uploader"] as const;
const threshold = 0.75;

function contentType(metadata: unknown) {
  if (typeof metadata !== "object" || metadata === null || !("contentType" in metadata)) return undefined;
  return typeof metadata.contentType === "string" ? metadata.contentType : undefined;
}

async function templateTitle(key: string, schema: Record<string, unknown>) {
  if (typeof schema.title === "string" && schema.title.trim()) return schema.title;
  try {
    const source = await readFile(join(process.cwd(), "templates", key, "template.json"), "utf8");
    const parsed = z.object({ title: z.string().min(1) }).passthrough()
      .parse(JSON.parse(source) as unknown);
    return parsed.title;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return key.replaceAll("-", " ");
    }
    throw error;
  }
}

export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole(...allowedRoles);
    const { id } = await params;
    const [document] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        storageKey: documents.storageKey,
        sha256: documents.sha256,
        metadata: documents.metadata,
        parentDocumentId: documents.parentDocumentId,
      }).from(documents).where(eq(documents.id, id)).limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
    if (document.parentDocumentId) {
      return Response.json({ error: "A split child document cannot be classified again." }, { status: 409 });
    }
    if (contentType(document.metadata) !== "application/pdf") {
      return Response.json({ error: "Only PDF documents can be classified page by page." }, { status: 415 });
    }

    const candidates = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        jsonSchema: templates.jsonSchema,
        rules: templates.rules,
      }).from(templates).where(and(
        or(isNull(templates.tenantId), eq(templates.tenantId, actor.tenantId)),
        eq(templates.status, "active"),
      )),
    );
    const extractionTemplates: ExtractionTemplate[] = candidates.map((template) => ({
      ...template,
      jsonSchema: z.record(z.string(), z.unknown()).parse(template.jsonSchema),
    }));
    const pageTemplates = await Promise.all(extractionTemplates.map(async (template) => ({
      id: template.id,
      key: template.key,
      version: template.version,
      title: await templateTitle(template.key, template.jsonSchema),
    })));

    const storage = await getObjectStorage();
    const stored = await storage.client.send(new GetObjectCommand({
      Bucket: storage.bucket,
      Key: document.storageKey,
    }));
    if (!stored.Body) throw new Error("Stored PDF has no content.");
    const bytes = await stored.Body.transformToByteArray();
    if (createHash("sha256").update(bytes).digest("hex") !== document.sha256) {
      throw new Error("Stored PDF checksum does not match.");
    }

    let pdf: PDFDocument;
    try {
      pdf = await PDFDocument.load(bytes);
    } catch {
      throw new PdfSplitError("The uploaded content is not a readable PDF.");
    }
    if (pdf.getPageCount() < 1 || pdf.getPageCount() > 100) {
      throw new PdfSplitError("Page classification supports PDFs with one to 100 pages.");
    }
    const pageDocuments: PreprocessedDocument[] = [];
    const pageTexts: string[] = [];
    for (let index = 0; index < pdf.getPageCount(); index += 1) {
      const singlePage = await PDFDocument.create();
      const [copy] = await singlePage.copyPages(pdf, [index]);
      if (!copy) throw new Error(`Unable to prepare page ${index + 1}.`);
      singlePage.addPage(copy);
      const pageBytes = new Uint8Array(await singlePage.save());
      const prepared = await preprocessDocument({ bytes: pageBytes, contentType: "application/pdf" });
      pageDocuments.push(prepared);
      const text = prepared.layout.map((item) => item.text).join(" ");
      pageTexts.push(text || (prepared.ocrFallbackPages.length
        ? "[Scanned page; inspect its image content.]"
        : ""));
    }

    const provider = process.env.CLAUDE_API_KEY ? new ClaudeExtractionProvider() : undefined;
    const result = await classifyPagesAndProposeRanges(
      pageTexts,
      pageTemplates,
      async (page) => {
        if (!provider) return { status: "needs_template", suggestions: [] };
        const prepared = pageDocuments[page - 1];
        if (!prepared) throw new Error(`Page ${page} was not preprocessed.`);
        const pagePdf = await PDFDocument.create();
        const [copy] = await pagePdf.copyPages(pdf, [page - 1]);
        if (!copy) throw new Error(`Unable to encode page ${page} for classification.`);
        pagePdf.addPage(copy);
        const pageHash = createHash("sha256").update(await pagePdf.save()).digest("hex");
        const key = classificationCacheKey(
          actor.tenantId,
          pageHash,
          extractionTemplates,
          threshold,
          provider.model,
        );
        const cached = await getCachedClassification(key);
        if (cached) return cached;
        const decision = await classifyDocumentAmongTemplates(
          prepared,
          extractionTemplates,
          provider,
          threshold,
        );
        await cacheClassification(key, decision);
        return decision;
      },
    );
    return Response.json({
      status: provider ? "classified" : "signals_only",
      providerAvailable: Boolean(provider),
      ...result,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof PdfSplitError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error("Unable to classify PDF pages.", error);
    return Response.json({ error: "Unable to classify PDF pages." }, { status: 503 });
  }
}
