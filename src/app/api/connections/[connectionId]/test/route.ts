import { AuthorizationError, requireRole } from "@/auth/authorization";
import { testConnectionHealth } from "@/connectors/health";
import { scheduleConnectionHealthCheck } from "@/queue/connection-health";
import { documentIdSchema } from "@/storage/upload-validation";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const actor = await requireRole("owner", "admin");
    const { connectionId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }

    await scheduleConnectionHealthCheck(actor.tenantId, connectionId);
    const result = await testConnectionHealth(actor.tenantId, connectionId, actor.userId);
    if (result.state === "not_found") {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }
    return Response.json(result);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to test connector connection.", error);
    return Response.json({ error: "Unable to test connector connection." }, { status: 500 });
  }
}
