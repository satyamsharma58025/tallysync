import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { getConnectorErrorPresentation } from "@/connectors/errors";
import { withTenant } from "@/db";
import { connections, deliveries } from "@/db/schema";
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
        .innerJoin(connections, eq(connections.id, deliveries.connectionId))
        .where(eq(deliveries.id, deliveryId))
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
