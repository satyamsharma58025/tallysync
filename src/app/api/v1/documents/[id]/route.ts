import { and, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { documents } from "@/db/schema";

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
        createdAt: documents.createdAt,
      }).from(documents).where(and(
        eq(documents.id, id),
        eq(documents.tenantId, key.tenantId),
      )).limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });
    return Response.json({ document: { ...document, createdAt: document.createdAt.toISOString() } });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
