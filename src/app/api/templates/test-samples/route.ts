import { createHash, randomUUID } from "node:crypto";
import { AuthorizationError, requireRole } from "../../../../auth/authorization";
import { env } from "../../../../env";
import { ClaudeExtractionProvider } from "../../../../extraction/providers/claude";
import { executeExtraction } from "../../../../extraction/pipeline";
import type { ExtractionTemplate } from "../../../../extraction/types";
import {
  buildCustomTemplateSchema,
  customTemplateRequestSchema,
} from "../../../../templates/custom-template";
import {
  inspectUploadedFile,
  sniffUploadContentType,
  UploadInspectionError,
} from "../../../../storage/file-inspection";
import { getAntivirusScanner } from "../../../../storage/antivirus";
import { MAX_UPLOAD_BYTES } from "../../../../storage/upload-constraints";

const sampleTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/tiff", "text/csv"]);
const maxSamples = 3;

function templateKey(title: string) {
  const key = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  return key || "custom-template";
}

export async function POST(request: Request) {
  try {
    await requireRole("owner", "admin");
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "Sample extraction requires CLAUDE_API_KEY." }, { status: 503 });
    }

    const form = await request.formData();
    const templateValue = form.get("template");
    let templateBody: unknown;
    try {
      templateBody = typeof templateValue === "string" ? JSON.parse(templateValue) as unknown : undefined;
    } catch {
      return Response.json({ error: "Provide a valid custom template definition." }, { status: 400 });
    }
    const parsedTemplate = customTemplateRequestSchema.safeParse(templateBody);
    if (!parsedTemplate.success) {
      return Response.json({ error: "Provide a valid custom template definition." }, { status: 400 });
    }
    const files = form.getAll("files");
    if (files.length < 1 || files.length > maxSamples || files.some((file) => !(file instanceof File))) {
      return Response.json({ error: "Upload between one and three sample files." }, { status: 400 });
    }

    const { jsonSchema, rules } = buildCustomTemplateSchema(parsedTemplate.data);
    const template: ExtractionTemplate = {
      id: randomUUID(),
      key: templateKey(parsedTemplate.data.title),
      version: 1,
      jsonSchema,
      rules,
    };
    const provider = new ClaudeExtractionProvider();
    const results = [];
    for (const entry of files) {
      if (!(entry instanceof File)) {
        return Response.json({ error: "Sample upload contains an invalid file." }, { status: 400 });
      }
      if (entry.size < 1 || entry.size > MAX_UPLOAD_BYTES) {
        return Response.json({ error: "Each sample file must be between 1 byte and 25 MB." }, { status: 413 });
      }
      const bytes = new Uint8Array(await entry.arrayBuffer());
      const contentType = sniffUploadContentType(bytes);
      if (!contentType || !sampleTypes.has(contentType)) {
        return Response.json({ error: "Sample files must be PDF, JPEG, PNG, TIFF, or CSV." }, { status: 415 });
      }
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      await inspectUploadedFile(
        bytes,
        contentType,
        entry.size,
        sha256,
        getAntivirusScanner(),
      );
      const result = await executeExtraction({ bytes, contentType }, template, provider);
      results.push({
        name: entry.name.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 180) || "sample",
        sourceHash: sha256,
        sourceText: result.fields
          .map((field) => field.sourceText)
          .filter((text): text is string => Boolean(text))
          .join("\n")
          .slice(0, 4_000),
        data: result.data,
        fields: result.fields,
        issues: result.issues,
        pageCount: result.pageCount,
      });
    }
    return Response.json({ results });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof UploadInspectionError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error(
      "Unable to test custom template samples.",
      error instanceof Error ? error.name : "Unknown error",
    );
    return Response.json({ error: "Unable to test custom template samples." }, { status: 502 });
  }
}
