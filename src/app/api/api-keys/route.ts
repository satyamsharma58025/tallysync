import { randomBytes, createHash } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { createApiKeySchema } from "@/api-keys/schemas";
import { withTenant } from "@/db";
import { apiKeys } from "@/db/schema";

function createToken() {
  const secret = `ts_live_${randomBytes(32).toString("base64url")}`;
  return {
    secret,
    prefix: secret.slice(0, 16),
    tokenHash: createHash("sha256").update(secret).digest("hex"),
  };
}

export async function GET() {
  try {
    const actor = await requireRole("owner", "admin");
    const keys = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: apiKeys.id,
        name: apiKeys.name,
        prefix: apiKeys.prefix,
        scopes: apiKeys.scopes,
        createdAt: apiKeys.createdAt,
        expiresAt: apiKeys.expiresAt,
        lastUsedAt: apiKeys.lastUsedAt,
        lastUsedIp: apiKeys.lastUsedIp,
        revokedAt: apiKeys.revokedAt,
      }).from(apiKeys).where(eq(apiKeys.tenantId, actor.tenantId))
        .orderBy(desc(apiKeys.createdAt)),
    );
    return Response.json({ keys });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to list API keys.", error);
    return Response.json({ error: "Unable to list API keys." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const parsed = createApiKeySchema.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) return Response.json({ error: "Invalid API key details." }, { status: 400 });
    const token = createToken();
    const result = await withTenant(actor.tenantId, async (tx) => {
      const activeKeys = await tx.select({ id: apiKeys.id }).from(apiKeys)
        .where(and(eq(apiKeys.tenantId, actor.tenantId), isNull(apiKeys.revokedAt)));
      if (activeKeys.length >= 20) return { state: "limit" as const };
      const [created] = await tx.insert(apiKeys).values({
        tenantId: actor.tenantId,
        name: parsed.data.name,
        prefix: token.prefix,
        tokenHash: token.tokenHash,
        scopes: [...new Set(parsed.data.scopes)],
        expiresAt: parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null,
      }).returning({ id: apiKeys.id });
      if (!created) throw new Error("API key insert did not return a row.");
      return { state: "created" as const, id: created.id };
    });
    if (result.state === "limit") {
      return Response.json({ error: "A workspace can have at most 20 active API keys." }, { status: 409 });
    }
    return Response.json({
      key: {
        id: result.id,
        name: parsed.data.name,
        prefix: token.prefix,
        scopes: [...new Set(parsed.data.scopes)],
        token: token.secret,
      },
    }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to create API key.", error);
    return Response.json({ error: "Unable to create API key." }, { status: 500 });
  }
}
