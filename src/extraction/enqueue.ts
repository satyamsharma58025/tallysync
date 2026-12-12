import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/db";
import { documents, extractionRuns, templates } from "@/db/schema";
import { env } from "@/env";
import { EXTRACTION_PROMPT_VERSION } from "@/extraction/pipeline";
import { getExtractionQueue, makeExtractionJobId } from "@/queue/extraction";

export class ExtractionEnqueueError extends Error {
  constructor(message: string, public readonly status: 404 | 503) {
    super(message);
    this.name = "ExtractionEnqueueError";
  }
}

export async function enqueueExtractionForDocument(
  tenantId: string,
  documentId: string,
  templateId: string,
) {
  if (!env.CLAUDE_API_KEY) throw new ExtractionEnqueueError("Extraction provider is not configured.", 503);

  const [document] = await withTenant(tenantId, (tx) =>
    tx.select({ id: documents.id, sha256: documents.sha256 })
      .from(documents)
      .where(eq(documents.id, documentId))
      .limit(1),
  );
  if (!document) throw new ExtractionEnqueueError("Document not found.", 404);

  const [template] = await withTenant(tenantId, (tx) =>
    tx.select({
      id: templates.id,
      key: templates.key,
      version: templates.version,
      status: templates.status,
    }).from(templates)
      .where(eq(templates.id, templateId))
      .limit(1),
  );
  if (!template || template.status !== "active") {
    throw new ExtractionEnqueueError("Template not found.", 404);
  }

  let [run] = await withTenant(tenantId, (tx) =>
    tx.select({ id: extractionRuns.id, status: extractionRuns.status })
      .from(extractionRuns)
      .where(and(
        eq(extractionRuns.documentId, document.id),
        eq(extractionRuns.templateId, template.id),
        eq(extractionRuns.templateVersion, template.version),
      ))
      .limit(1),
  );
  if (!run) {
    const [created] = await withTenant(tenantId, (tx) =>
      tx.insert(extractionRuns).values({
        id: randomUUID(),
        tenantId,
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
      }).returning({ id: extractionRuns.id, status: extractionRuns.status }),
    );
    run = created ?? (await withTenant(tenantId, (tx) =>
      tx.select({ id: extractionRuns.id, status: extractionRuns.status })
        .from(extractionRuns)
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
    return { runId: run.id, status: run.status, duplicate: true };
  }

  try {
    if (run.status === "failed") {
      await withTenant(tenantId, (tx) =>
        tx.update(extractionRuns).set({ status: "queued", error: null })
          .where(eq(extractionRuns.id, run.id)),
      );
    }
    await withTenant(tenantId, (tx) =>
      tx.update(documents)
        .set({ status: run.status === "processing" ? "processing" : "queued" })
        .where(eq(documents.id, document.id)),
    );

    const jobData = {
      tenantId,
      runId: run.id,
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
    return {
      jobId,
      runId: run.id,
      status: run.status === "processing" ? "processing" : "queued",
      duplicate: Boolean(existing),
    };
  } catch (error) {
    try {
      await withTenant(tenantId, async (tx) => {
        await tx.update(extractionRuns)
          .set({ status: "failed", error: "Unable to enqueue extraction job." })
          .where(eq(extractionRuns.id, run.id));
        await tx.update(documents)
          .set({ status: "failed" })
          .where(eq(documents.id, document.id));
      });
    } catch (persistError) {
      console.error(`Unable to persist enqueue failure for extraction run ${run.id}.`, persistError);
    }
    throw error;
  }
}
