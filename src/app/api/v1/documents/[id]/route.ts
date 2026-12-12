import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { documents } from "@/db/schema";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    const key = await authenticateApiKey(request, "documents:read");
    const { id } = await params;
    if (!z.uuid().safeParse(id).success) return Response.json({ error: "Document not found." }, { status: 404 });
    const [document] = await withTenant(key.tenantId, (tx) =>
      tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        metadata: documents.metadata,
        createdAt: documents.createdAt,
      }).from(documents).where(and(
        eq(documents.id, id),
        eq(documents.tenantId, key.tenantId),
      )).limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
    const metadata = isRecord(document.metadata) ? document.metadata : {};
    const processing = isRecord(metadata.apiProcessing) ? metadata.apiProcessing : undefined;
    const classification = isRecord(metadata.classification) ? metadata.classification : undefined;
    return Response.json({
      document: {
        id: document.id,
        name: document.name,
        status: document.status,
        createdAt: document.createdAt.toISOString(),
        ...(processing && typeof processing.stage === "string" ? {
          processing: {
            stage: processing.stage,
            ...(typeof processing.template === "string" ? { template: processing.template } : {}),
            ...(typeof classification?.templateKey === "string"
              ? { selectedTemplate: classification.templateKey }
              : {}),
            ...(typeof processing.deliver === "boolean" ? { deliver: processing.deliver } : {}),
          },
        } : {}),
      },
    });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
