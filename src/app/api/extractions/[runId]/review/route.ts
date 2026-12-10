import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { auditEvents, documents, extractedFields, extractionRuns, reviews } from "@/db/schema";
import { documentIdSchema } from "@/storage/upload-validation";
import { buildReviewChanges } from "@/review/corrections";
import { enqueueApprovedRunDeliveries } from "@/connectors/triggers";

const reviewRoles = ["owner", "admin", "reviewer"] as const;
const bodySchema = z.object({
  status: z.enum(["approved", "rejected"]),
  corrections: z.record(z.string().min(1), z.unknown()).default({}),
}).strict();

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  try {
    const actor = await requireRole(...reviewRoles);
    const { runId } = await params;
    const parsedId = documentIdSchema.safeParse(runId);
    if (!parsedId.success) return Response.json({ error: "Extraction run not found." }, { status: 404 });

    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid review status and corrections are required." }, { status: 400 });
    }

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [run] = await tx.select({
        id: extractionRuns.id,
        documentId: extractionRuns.documentId,
        status: extractionRuns.status,
      }).from(extractionRuns).where(eq(extractionRuns.id, parsedId.data)).limit(1);
      if (!run) return { ok: false as const, error: "Extraction run not found.", statusCode: 404 as const };
      if (run.status === "rejected") {
        return { ok: false as const, error: "Rejected runs cannot be reviewed again.", statusCode: 409 as const };
      }

      const fields = await tx.select({
        id: extractedFields.id,
        path: extractedFields.path,
        value: extractedFields.value,
      }).from(extractedFields).where(eq(extractedFields.runId, run.id));
      const byPath = new Map(fields.map((field) => [field.path, field]));
      const correctionResult = buildReviewChanges(fields, parsed.data.corrections);
      if (!correctionResult.ok) {
        return { ok: false as const, error: correctionResult.error, statusCode: 400 as const };
      }
      const { changes } = correctionResult;

      for (const change of changes) {
        const field = byPath.get(change.path);
        if (!field) throw new Error("Validated review field disappeared.");
        await tx.update(extractedFields)
          .set({ value: change.to })
          .where(and(eq(extractedFields.id, field.id), eq(extractedFields.runId, run.id)));
      }

      const nextStatus = parsed.data.status;
      await tx.insert(reviews).values({
        tenantId: actor.tenantId,
        runId: run.id,
        reviewer: actor.userId,
        status: nextStatus,
        corrections: { changes },
      });
      await tx.update(extractionRuns)
        .set({ status: nextStatus })
        .where(eq(extractionRuns.id, run.id));
      await tx.update(documents)
        .set({ status: nextStatus })
        .where(eq(documents.id, run.documentId));
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: `review.${nextStatus}`,
        entityType: "extraction_run",
        entityId: run.id,
        payload: { status: nextStatus, changes },
      });
      return { ok: true as const, status: nextStatus, changedFields: changes.length };
    });

    if (!result.ok) return Response.json({ error: result.error }, { status: result.statusCode });
    if (result.status === "approved") {
      const deliveries = await enqueueApprovedRunDeliveries(actor.tenantId, parsedId.data);
      if (deliveries.state !== "ready") {
        console.error(`Approved run ${parsedId.data} could not resolve active delivery mappings.`);
        return Response.json({
          ...result,
          reviewSaved: true,
          deliveryError: "Review was saved, but delivery mappings could not be resolved.",
        }, { status: 503 });
      }
      if (deliveries.errors.length > 0) {
        return Response.json({
          ...result,
          reviewSaved: true,
          deliveries: deliveries.deliveries,
          deliveryErrors: deliveries.errors.length,
        }, { status: 503 });
      }
      return Response.json({ ...result, deliveries: deliveries.deliveries });
    }
    return Response.json(result);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to save extraction review.", error);
    return Response.json({ error: "Unable to save extraction review." }, { status: 500 });
  }
}
