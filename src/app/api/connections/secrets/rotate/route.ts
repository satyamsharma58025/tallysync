import { AuthorizationError, requireRole } from "@/auth/authorization";
import { rotateTenantDataKey } from "@/connectors/tenant-key-store";

const rotationRoles = ["owner", "admin"] as const;

export async function POST() {
  try {
    const actor = await requireRole(...rotationRoles);
    const result = await rotateTenantDataKey(actor.tenantId);
    return Response.json({ rotated: true, ...result });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to rotate tenant connector secrets.", error);
    return Response.json({ error: "Unable to rotate connector secrets." }, { status: 500 });
  }
}
