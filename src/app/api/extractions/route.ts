import { z } from "zod";
import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, templates } from "@/db/schema";
import { getExtractionQueue, makeExtractionJobId } from "@/queue/extraction";

const requestSchema = z.object({
  documentId: z.uuid(),
  templateId: z.uuid(),
});

const extractionRoles = ["owner", "admin", "reviewer", "uploader"] as const;

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...extractionRoles);
    const body = await request.json().catch(() => undefined);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid documentId and templateId are required." }, { status: 400 });
    }

    const [document] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        sha256: documents.sha256,
      }).from(documents).where(eq(documents.id, parsed.data.documentId)).limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });

    const [template] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        status: templates.status,
      }).from(templates)
        .where(eq(templates.id, parsed.data.templateId))
        .limit(1),
    );
    if (!template || template.status !== "active") {
      return Response.json({ error: "Template not found." }, { status: 404 });
    }

    const jobData = {
      tenantId: actor.tenantId,
      documentId: document.id,
      fileHash: document.sha256,
      templateId: template.id,
      templateKey: template.key,
      templateVersion: template.version,
    };
    const jobId = makeExtractionJobId(jobData);
    const queue = getExtractionQueue();
    const existing = await queue.getJob(jobId);
    if (existing && await existing.getState() === "failed") {
      await existing.retry("failed");
    } else if (!existing) {
      await queue.add("extract", jobData, { jobId });
    }

    return Response.json({ jobId, status: "queued", duplicate: Boolean(existing) }, { status: 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to enqueue extraction.", error);
    return Response.json({ error: "Unable to enqueue extraction." }, { status: 503 });
  }
}
