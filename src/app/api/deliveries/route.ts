import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { enqueueApprovedRunDeliveries } from "@/connectors/triggers";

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
