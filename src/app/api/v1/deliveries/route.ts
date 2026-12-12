import { and, desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { deliveries } from "@/db/schema";

export async function GET(request: Request) {
  await connection();
  try {
    const key = await authenticateApiKey(request, "deliveries:read");
    const rawStatus = new URL(request.url).searchParams.get("status");
    const statusSchema = z.enum(["queued", "sending", "delivered", "failed", "dead"]);
    const parsedStatus = rawStatus ? statusSchema.safeParse(rawStatus) : undefined;
    if (parsedStatus && !parsedStatus.success) {
      return Response.json({ error: "Invalid delivery status." }, { status: 400 });
    }
    const status = parsedStatus?.success ? parsedStatus.data : undefined;
    const items = await withTenant(key.tenantId, (tx) =>
      tx.select({
        id: deliveries.id,
        runId: deliveries.runId,
        connectionId: deliveries.connectionId,
        mappingId: deliveries.mappingId,
        mappingVersion: deliveries.mappingVersion,
        status: deliveries.status,
        attempts: deliveries.attempts,
        errorCode: deliveries.errorCode,
        createdAt: deliveries.createdAt,
        updatedAt: deliveries.updatedAt,
      }).from(deliveries)
        .where(and(
          eq(deliveries.tenantId, key.tenantId),
          status ? eq(deliveries.status, status) : undefined,
        ))
        .orderBy(desc(deliveries.updatedAt))
        .limit(250),
    );
    return Response.json({
      deliveries: items.map((item) => ({
        ...item,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
