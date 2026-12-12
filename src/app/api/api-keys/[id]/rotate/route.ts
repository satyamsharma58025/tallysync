import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { apiKeys } from "@/db/schema";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await requireRole("owner", "admin");
    const { id } = await params;
    if (!z.uuid().safeParse(id).success) return Response.json({ error: "API key not found." }, { status: 404 });
    const secret = `ts_live_${randomBytes(32).toString("base64url")}`;
    const tokenHash = createHash("sha256").update(secret).digest("hex");
    const prefix = secret.slice(0, 16);
    const rotated = await withTenant(actor.tenantId, async (tx) => {
      const [oldKey] = await tx.select({
        id: apiKeys.id,
        name: apiKeys.name,
        scopes: apiKeys.scopes,
        expiresAt: apiKeys.expiresAt,
      }).from(apiKeys).where(and(
        eq(apiKeys.id, id),
        eq(apiKeys.tenantId, actor.tenantId),
        isNull(apiKeys.revokedAt),
      )).for("update").limit(1);
      if (!oldKey) return null;
      await tx.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, oldKey.id));
      const [newKey] = await tx.insert(apiKeys).values({
        tenantId: actor.tenantId,
        name: oldKey.name,
        prefix,
        tokenHash,
        scopes: oldKey.scopes,
        expiresAt: oldKey.expiresAt,
      }).returning({ id: apiKeys.id });
      if (!newKey) throw new Error("Rotated API key insert did not return a row.");
      return { oldId: oldKey.id, newId: newKey.id, name: oldKey.name, scopes: oldKey.scopes };
    });
    if (!rotated) return Response.json({ error: "API key not found or already revoked." }, { status: 404 });
    return Response.json({
      previousKeyId: rotated.oldId,
      key: { id: rotated.newId, name: rotated.name, prefix, scopes: rotated.scopes, token: secret },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to rotate API key.", error);
    return Response.json({ error: "Unable to rotate API key." }, { status: 500 });
  }
}
