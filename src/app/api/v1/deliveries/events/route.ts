import { and, desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { withTenant } from "@/db";
import { deliveries, deliveryEvents } from "@/db/schema";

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
    const events = await withTenant(key.tenantId, (tx) =>
      tx.select({
        deliveryId: deliveryEvents.deliveryId,
        status: deliveryEvents.status,
        attempt: deliveryEvents.attempt,
        errorCode: deliveryEvents.errorCode,
        createdAt: deliveryEvents.createdAt,
      }).from(deliveryEvents)
        .innerJoin(deliveries, and(
          eq(deliveries.id, deliveryEvents.deliveryId),
          eq(deliveries.tenantId, deliveryEvents.tenantId),
        ))
        .where(and(
          eq(deliveryEvents.tenantId, key.tenantId),
          status ? eq(deliveries.status, status) : undefined,
        ))
        .orderBy(desc(deliveryEvents.createdAt))
        .limit(250),
    );
    return Response.json({
      events: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
    });
  } catch (error) {
    return apiKeyErrorResponse(error);
  }
}
