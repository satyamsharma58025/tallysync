import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { getConnectorErrorPresentation } from "@/connectors/errors";
import { withTenant } from "@/db";
import { auditEvents, connections, deliveries, deliveryEvents } from "@/db/schema";
import { retryDeliveryJob } from "@/queue/delivery";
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
        attempts: deliveries.attempts,
        errorCode: deliveries.errorCode,
        errorMessage: deliveries.errorMessage,
        nextRetryAt: deliveries.nextRetryAt,
      }).from(deliveries).where(and(
        eq(deliveries.id, deliveryId),
        eq(deliveries.tenantId, actor.tenantId),
      )).for("update").limit(1);
      if (!delivery) return null;
      if (action.data.action === "retry" && !["failed", "dead"].includes(delivery.status)) {
        return { state: "not_retryable" as const };
      }
      if (action.data.action === "discard" && delivery.status !== "dead") {
        return { state: "not_discardable" as const };
      }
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
        attempt: delivery.attempts + 1,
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
      return {
        state: "updated" as const,
        previousStatus: delivery.status,
        previousAttempts: delivery.attempts,
        previousErrorCode: delivery.errorCode,
        previousErrorMessage: delivery.errorMessage,
        previousNextRetryAt: delivery.nextRetryAt,
      };
    });
    if (!result) return Response.json({ error: "Delivery not found." }, { status: 404 });
    if (result.state === "not_retryable") {
      return Response.json({ error: "Only failed or dead deliveries can be retried." }, { status: 409 });
    }
    if (result.state === "not_discardable") {
      return Response.json({ error: "Only dead deliveries can be discarded." }, { status: 409 });
    }
    if (action.data.action === "retry") {
      try {
        await retryDeliveryJob(actor.tenantId, deliveryId);
      } catch (error) {
        await withTenant(actor.tenantId, async (tx) => {
          const [restored] = await tx.update(deliveries).set({
            status: result.previousStatus,
            errorCode: result.previousErrorCode,
            errorMessage: result.previousErrorMessage,
            nextRetryAt: result.previousNextRetryAt,
            updatedAt: new Date(),
          }).where(and(
            eq(deliveries.id, deliveryId),
            eq(deliveries.tenantId, actor.tenantId),
            eq(deliveries.status, "queued"),
          )).returning({ id: deliveries.id });
          if (!restored) return;
          await tx.insert(deliveryEvents).values({
            tenantId: actor.tenantId,
            deliveryId,
            attempt: result.previousAttempts,
            status: result.previousStatus,
            errorCode: result.previousErrorCode,
            errorMessage: result.previousErrorMessage,
          });
          await tx.insert(auditEvents).values({
            tenantId: actor.tenantId,
            actor: actor.userId,
            action: "delivery.retry_enqueue_failed",
            entityType: "delivery",
            entityId: deliveryId,
            payload: { reason: "queue_unavailable" },
          });
        });
        throw error;
      }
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
