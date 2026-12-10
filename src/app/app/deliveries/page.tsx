import { and, desc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { connections, deliveries, deliveryEvents } from "@/db/schema";
import { DeliveryLogWorkspace } from "./workspace";

export const instant = false;

export default async function DeliveriesPage() {
  let actor;
  try {
    actor = await requireRole("owner", "admin", "reviewer", "uploader", "viewer");
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app");
    }
    throw error;
  }

  const items = await withTenant(actor.tenantId, async (tx) => {
    const deliveriesList = await tx.select({
      id: deliveries.id,
      runId: deliveries.runId,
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
      .where(eq(deliveries.tenantId, actor.tenantId))
      .orderBy(desc(deliveries.updatedAt))
      .limit(250);

    const history = await tx.select({
      deliveryId: deliveryEvents.deliveryId,
      attempt: deliveryEvents.attempt,
      status: deliveryEvents.status,
      errorCode: deliveryEvents.errorCode,
      errorMessage: deliveryEvents.errorMessage,
      createdAt: deliveryEvents.createdAt,
    }).from(deliveryEvents)
      .where(eq(deliveryEvents.tenantId, actor.tenantId))
      .orderBy(desc(deliveryEvents.createdAt))
      .limit(2_000);

    return { deliveriesList, history };
  });

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>CONNECTION ACTIVITY</p><h1>Deliveries</h1></div>
      </div>
      <DeliveryLogWorkspace
        canManage={actor.role === "owner" || actor.role === "admin"}
        initialItems={items.deliveriesList.map((item) => ({
          ...item,
          nextRetryAt: item.nextRetryAt?.toISOString() ?? null,
          createdAt: item.createdAt.toISOString(),
          updatedAt: item.updatedAt.toISOString(),
        }))}
        history={items.history.map((item) => ({
          ...item,
          createdAt: item.createdAt.toISOString(),
        }))}
      />
    </main>
  );
}
