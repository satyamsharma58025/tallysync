import { z } from "zod";
import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractionRuns } from "@/db/schema";
import { env } from "@/env";
import { enqueueExtractionForDocument, ExtractionEnqueueError } from "@/extraction/enqueue";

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

    const result = await enqueueExtractionForDocument(
      actor.tenantId,
      parsed.data.documentId,
      parsed.data.templateId,
    );
    queuedRunId = result.runId;
    return Response.json({
      ...result,
    }, { status: 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof ExtractionEnqueueError) {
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
