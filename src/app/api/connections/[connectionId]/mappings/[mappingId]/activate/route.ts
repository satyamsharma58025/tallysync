import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { activateMappingVersion } from "@/connectors/mapping-store";
import { documentIdSchema } from "@/storage/upload-validation";

const mappingRoles = ["owner", "admin"] as const;

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ connectionId: string; mappingId: string }> },
) {
  try {
    const actor = await requireRole(...mappingRoles);
    const { connectionId, mappingId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success || !z.uuid().safeParse(mappingId).success) {
      return Response.json({ error: "Mapping not found." }, { status: 404 });
    }

    const result = await activateMappingVersion(
      actor.tenantId,
      actor.userId,
      connectionId,
      mappingId,
    );
    if (result.state === "connection_not_found" || result.state === "mapping_not_found") {
      return Response.json({ error: "Mapping not found." }, { status: 404 });
    }
    if (result.state === "template_not_found") {
      return Response.json({ error: "The mapping's template version is no longer active." }, { status: 409 });
    }
    return Response.json({ id: result.mapping.id, version: result.mapping.version, status: "active" });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to activate connector mapping.", error);
    return Response.json({ error: "Unable to activate connector mapping." }, { status: 500 });
  }
}
