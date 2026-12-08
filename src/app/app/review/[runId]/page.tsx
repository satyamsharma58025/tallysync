import { notFound, redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents, extractedFields, extractionRuns, reviews, templates } from "@/db/schema";
import { ReviewWorkspace } from "../review-workspace";

const reviewRoles = ["owner", "admin", "reviewer"] as const;

export const instant = false;

function scalar(value: unknown): value is string | number | boolean | null {
  return value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value));
}

function bbox(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4
    || !value.every((coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate))) {
    return null;
  }
  return [value[0], value[1], value[2], value[3]];
}

export default async function ReviewRunPage({
  params,
}: {
  params: Promise<{ runId: string }>;
}) {
  let actor;
  try {
    actor = await requireRole(...reviewRoles);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app/review");
    }
    throw error;
  }

  const { runId } = await params;
  const parsedRunId = z.uuid().safeParse(runId);
  if (!parsedRunId.success) notFound();
  const [run] = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: extractionRuns.id,
      status: extractionRuns.status,
      documentName: documents.name,
      contentType: documents.metadata,
      templateKey: templates.key,
    }).from(extractionRuns)
      .innerJoin(documents, eq(documents.id, extractionRuns.documentId))
      .innerJoin(templates, eq(templates.id, extractionRuns.templateId))
      .where(and(eq(extractionRuns.id, parsedRunId.data), eq(extractionRuns.tenantId, actor.tenantId)))
      .limit(1),
  );
  if (!run) notFound();
  if (!["needs_review", "completed", "approved", "rejected"].includes(run.status)) notFound();

  const [fields, history] = await Promise.all([
    withTenant(actor.tenantId, (tx) =>
      tx.select({
        path: extractedFields.path,
        value: extractedFields.value,
        confidence: extractedFields.confidence,
        page: extractedFields.page,
        bbox: extractedFields.bbox,
        sourceText: extractedFields.sourceText,
      }).from(extractedFields)
        .where(and(eq(extractedFields.runId, run.id), eq(extractedFields.tenantId, actor.tenantId)))
        .orderBy(asc(extractedFields.path)),
    ),
    withTenant(actor.tenantId, (tx) =>
      tx.select({
        status: reviews.status,
        createdAt: reviews.createdAt,
        corrections: reviews.corrections,
      }).from(reviews)
        .where(and(eq(reviews.runId, run.id), eq(reviews.tenantId, actor.tenantId)))
        .orderBy(asc(reviews.createdAt)),
    ),
  ]);
  const metadata = typeof run.contentType === "object" && run.contentType !== null
    && "contentType" in run.contentType && typeof run.contentType.contentType === "string"
    ? run.contentType.contentType
    : "";
  const serializableFields = fields.flatMap((field) => scalar(field.value) ? [{
    path: field.path,
    value: field.value,
    confidence: Number(field.confidence ?? 0),
    page: field.page,
    bbox: bbox(field.bbox),
    sourceText: field.sourceText,
  }] : []);

  return (
    <ReviewWorkspace
      runId={run.id}
      documentName={run.documentName}
      contentType={metadata}
      status={run.status}
      fields={serializableFields}
      history={history.map((entry) => ({
        status: entry.status,
        createdAt: entry.createdAt.toISOString(),
        corrections: JSON.stringify(entry.corrections, null, 2),
      }))}
    />
  );
}
