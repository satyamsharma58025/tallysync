import { and, asc, eq, isNull, or } from "drizzle-orm";
import { connection } from "next/server";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { templates } from "@/db/schema";

export async function GET(request: Request) {
  await connection();
  try {
    const key = await authenticateApiKey(request, "documents:read");
    const items = await withTenant(key.tenantId, (tx) =>
      tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        jsonSchema: templates.jsonSchema,
        rules: templates.rules,
        status: templates.status,
      }).from(templates).where(and(
        or(isNull(templates.tenantId), eq(templates.tenantId, key.tenantId)),
        eq(templates.status, "active"),
      )).orderBy(asc(templates.key), asc(templates.version)),
    );
    return Response.json({ templates: items });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
