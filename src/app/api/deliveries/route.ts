import { z } from "zod";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { enqueueApprovedRunDeliveries } from "@/connectors/triggers";
import { withTenant } from "@/db";
import { connections, deliveries } from "@/db/schema";

const deliveryRoles = ["owner", "admin", "reviewer"] as const;
const bodySchema = z.object({
  runId: z.uuid(),
  connectionId: z.uuid().optional(),
}).strict();

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...deliveryRoles);
    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid approved run and optional connection are required." }, { status: 400 });
    }
    const result = await enqueueApprovedRunDeliveries(
      actor.tenantId,
      parsed.data.runId,
      parsed.data.connectionId,
    );
    if (result.state === "not_found") return Response.json({ error: "Extraction run not found." }, { status: 404 });
    if (result.state === "not_approved") {
      return Response.json({ error: "Only approved extraction runs can be delivered." }, { status: 409 });
    }
    if (result.state === "mapping_not_found") {
      return Response.json({ error: "No active mapping exists for this connection and run." }, { status: 404 });
    }
    if (result.errors.length) {
      return Response.json({
        queued: result.deliveries.filter((delivery) => delivery.enqueued).length,
        deliveries: result.deliveries,
        errors: result.errors,
      }, { status: 503 });
    }
    return Response.json({
      queued: result.deliveries.filter((delivery) => delivery.enqueued).length,
      deliveries: result.deliveries,
    }, { status: 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to enqueue approved run deliveries.", error);
    return Response.json({ error: "Unable to enqueue deliveries." }, { status: 503 });
  }
}

export async function GET(request: Request) {
  try {
    const actor = await requireRole(...(["owner", "admin", "reviewer", "uploader", "viewer"] as const));
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const connectionId = url.searchParams.get("connectionId");
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const allowedStatuses = new Set(["queued", "sending", "delivered", "failed", "dead"]);
    const statusFilter = status && allowedStatuses.has(status)
      ? status as "queued" | "sending" | "delivered" | "failed" | "dead"
      : undefined;

    const items = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: deliveries.id,
        runId: deliveries.runId,
        connectionId: deliveries.connectionId,
        connectionName: connections.name,
        connectorId: connections.connectorId,
        status: deliveries.status,
        attempts: deliveries.attempts,
        errorCode: deliveries.errorCode,
        errorMessage: deliveries.errorMessage,
        nextRetryAt: deliveries.nextRetryAt,
        createdAt: deliveries.createdAt,
        updatedAt: deliveries.updatedAt,
      }).from(deliveries)
        .innerJoin(connections, and(
          eq(connections.id, deliveries.connectionId),
          eq(connections.tenantId, deliveries.tenantId),
        ))
        .where(and(
          eq(deliveries.tenantId, actor.tenantId),
          statusFilter ? eq(deliveries.status, statusFilter) : undefined,
          connectionId ? eq(deliveries.connectionId, connectionId) : undefined,
          from ? gte(deliveries.createdAt, new Date(from)) : undefined,
          to ? lte(deliveries.createdAt, new Date(to)) : undefined,
        ))
        .orderBy(desc(deliveries.updatedAt))
        .limit(250),
    );
    return Response.json({
      items: items.map((item) => ({
        ...item,
        nextRetryAt: item.nextRetryAt?.toISOString() ?? null,
        createdAt: item.createdAt.toISOString(),
        updatedAt: item.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to list deliveries.", error);
    return Response.json({ error: "Unable to list deliveries." }, { status: 500 });
  }
}
