import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { getConnectorErrorPresentation } from "@/connectors/errors";
import { withTenant } from "@/db";
import { auditEvents, connections, deliveries, deliveryEvents } from "@/db/schema";
import { getDeliveryQueue } from "@/queue/delivery";
import { documentIdSchema } from "@/storage/upload-validation";

const deliveryRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ deliveryId: string }> },
) {
  try {
    const actor = await requireRole(...deliveryRoles);
    const { deliveryId } = await params;
    if (!documentIdSchema.safeParse(deliveryId).success) {
      return Response.json({ error: "Delivery not found." }, { status: 404 });
    }
    const [delivery] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: deliveries.id,
        status: deliveries.status,
        attempts: deliveries.attempts,
        connectionId: connections.id,
        connectionName: connections.name,
        connectorId: connections.connectorId,
        errorCode: deliveries.errorCode,
      }).from(deliveries)
        .innerJoin(connections, and(
          eq(connections.id, deliveries.connectionId),
          eq(connections.tenantId, deliveries.tenantId),
        ))
        .where(and(
          eq(deliveries.id, deliveryId),
          eq(deliveries.tenantId, actor.tenantId),
        ))
        .limit(1),
    );
    if (!delivery) return Response.json({ error: "Delivery not found." }, { status: 404 });
    return Response.json({
      ...delivery,
      error: delivery.errorCode ? getConnectorErrorPresentation(delivery.errorCode) : null,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to load delivery status.", error);
    return Response.json({ error: "Unable to load delivery status." }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ deliveryId: string }> },
) {
  try {
    const actor = await requireRole("owner", "admin");
    const { deliveryId } = await params;
    if (!documentIdSchema.safeParse(deliveryId).success) {
      return Response.json({ error: "Delivery not found." }, { status: 404 });
    }
    const body = await request.json().catch(() => undefined);
    const action = z.object({ action: z.enum(["retry", "discard"]) }).safeParse(body);
    if (!action.success) return Response.json({ error: "Choose retry or discard." }, { status: 400 });

    const result = await withTenant(actor.tenantId, async (tx) => {
      const [delivery] = await tx.select({
        id: deliveries.id,
        status: deliveries.status,
      }).from(deliveries).where(and(
        eq(deliveries.id, deliveryId),
        eq(deliveries.tenantId, actor.tenantId),
      )).limit(1);
      if (!delivery) return null;
      const nextStatus = action.data.action === "retry" ? "queued" : "dead";
      await tx.update(deliveries).set({
        status: nextStatus,
        nextRetryAt: null,
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date(),
      }).where(eq(deliveries.id, deliveryId));
      await tx.insert(deliveryEvents).values({
        tenantId: actor.tenantId,
        deliveryId,
        attempt: delivery.status === "queued" ? 0 : 1,
        status: nextStatus,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: action.data.action === "retry" ? "delivery.retried" : "delivery.discarded",
        entityType: "delivery",
        entityId: deliveryId,
        payload: { previousStatus: delivery.status },
      });
      return delivery;
    });
    if (!result) return Response.json({ error: "Delivery not found." }, { status: 404 });
    if (action.data.action === "retry") {
      await getDeliveryQueue().add(
        "deliver",
        { tenantId: actor.tenantId, deliveryId },
        { jobId: `delivery-${deliveryId}` },
      );
    }
    return Response.json({ id: deliveryId, status: action.data.action === "retry" ? "queued" : "dead" });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to update delivery.", error);
    return Response.json({ error: "Unable to update delivery." }, { status: 500 });
  }
}
