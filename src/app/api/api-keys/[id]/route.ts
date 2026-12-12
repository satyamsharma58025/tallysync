import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { apiKeys } from "@/db/schema";

export async function PATCH(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await requireRole("owner", "admin");
    const { id } = await params;
    if (!z.uuid().safeParse(id).success) return Response.json({ error: "API key not found." }, { status: 404 });
    const [revoked] = await withTenant(actor.tenantId, (tx) =>
      tx.update(apiKeys).set({ revokedAt: new Date() })
        .where(and(
          eq(apiKeys.id, id),
          eq(apiKeys.tenantId, actor.tenantId),
          isNull(apiKeys.revokedAt),
        )).returning({ id: apiKeys.id }),
    );
    if (!revoked) return Response.json({ error: "API key not found or already revoked." }, { status: 404 });
    return Response.json({ id: revoked.id, revoked: true });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to revoke API key.", error);
    return Response.json({ error: "Unable to revoke API key." }, { status: 500 });
  }
}
