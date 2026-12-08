import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns, templates } from "@/db/schema";
import { env } from "@/env";
import { EXTRACTION_PROMPT_VERSION } from "@/extraction/pipeline";
import { getExtractionQueue, makeExtractionJobId } from "@/queue/extraction";

const requestSchema = z.object({
  documentId: z.uuid(),
  templateId: z.uuid(),
});

const extractionRoles = ["owner", "admin", "reviewer", "uploader"] as const;

export async function POST(request: Request) {
  let queuedRunId: string | undefined;
  let tenantId: string | undefined;
  let queuedDocumentId: string | undefined;
  try {
    const actor = await requireRole(...extractionRoles);
    tenantId = actor.tenantId;
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "Extraction provider is not configured." }, { status: 503 });
    }

    const body = await request.json().catch(() => undefined);
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid documentId and templateId are required." }, { status: 400 });
    }
    queuedDocumentId = parsed.data.documentId;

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

    let [run] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: extractionRuns.id,
        status: extractionRuns.status,
      }).from(extractionRuns)
        .where(and(
          eq(extractionRuns.documentId, document.id),
          eq(extractionRuns.templateId, template.id),
          eq(extractionRuns.templateVersion, template.version),
        ))
        .limit(1),
    );
    if (!run) {
      const [created] = await withTenant(actor.tenantId, (tx) =>
        tx.insert(extractionRuns).values({
          id: randomUUID(),
          tenantId: actor.tenantId,
          documentId: document.id,
          templateId: template.id,
          templateVersion: template.version,
          provider: "anthropic",
          model: env.CLAUDE_MODEL ?? "claude-sonnet-4-6",
          promptVersion: EXTRACTION_PROMPT_VERSION,
          status: "queued",
        }).onConflictDoNothing({
          target: [
            extractionRuns.tenantId,
            extractionRuns.documentId,
            extractionRuns.templateId,
            extractionRuns.templateVersion,
          ],
        }).returning({
          id: extractionRuns.id,
          status: extractionRuns.status,
        }),
      );
      run = created ?? (await withTenant(actor.tenantId, (tx) =>
        tx.select({
          id: extractionRuns.id,
          status: extractionRuns.status,
        }).from(extractionRuns)
          .where(and(
            eq(extractionRuns.documentId, document.id),
            eq(extractionRuns.templateId, template.id),
            eq(extractionRuns.templateVersion, template.version),
          ))
          .limit(1),
      ))[0];
    }
    if (!run) throw new Error("Unable to create or locate the extraction run.");
    if (["completed", "needs_review", "approved", "rejected"].includes(run.status)) {
      return Response.json({ runId: run.id, status: run.status, duplicate: true }, { status: 202 });
    }
    const runId = run.id;
    queuedRunId = runId;
    if (run.status === "failed") {
      await withTenant(actor.tenantId, (tx) =>
        tx.update(extractionRuns).set({ status: "queued", error: null })
          .where(eq(extractionRuns.id, runId)),
      );
    }
    await withTenant(actor.tenantId, (tx) =>
      tx.update(documents)
        .set({ status: run.status === "processing" ? "processing" : "queued" })
        .where(eq(documents.id, document.id)),
    );

    const jobData = {
      tenantId: actor.tenantId,
      runId,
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

    return Response.json({
      jobId,
      runId,
      status: "queued",
      duplicate: Boolean(existing),
    }, { status: 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    const failedRunId = queuedRunId;
    const failedTenantId = tenantId;
    const failedDocumentId = queuedDocumentId;
    if (failedRunId && failedTenantId && failedDocumentId) {
      try {
        await withTenant(failedTenantId, async (tx) => {
          await tx.update(extractionRuns)
            .set({ status: "failed", error: "Unable to enqueue extraction job." })
            .where(eq(extractionRuns.id, failedRunId));
          await tx.update(documents)
            .set({ status: "failed" })
            .where(eq(documents.id, failedDocumentId));
        });
      } catch (updateError) {
        console.error("Unable to mark the extraction run as failed.", updateError);
      }
    }
    console.error("Unable to enqueue extraction.", error);
    return Response.json({ error: "Unable to enqueue extraction." }, { status: 503 });
  }
}
