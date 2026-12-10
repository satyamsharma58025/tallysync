import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { mappingRulesSchema } from "@/connectors/mapping-rules";
import { saveMappingVersion } from "@/connectors/mapping-store";
import { documentIdSchema } from "@/storage/upload-validation";

const mappingRoles = ["owner", "admin"] as const;
const bodySchema = z.object({
  templateId: z.uuid(),
  templateVersion: z.number().int().positive(),
  rules: mappingRulesSchema,
}).strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const actor = await requireRole(...mappingRoles);
    const { connectionId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }

    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "A valid template and mapping rules are required." }, { status: 400 });
    }

    const result = await saveMappingVersion(actor.tenantId, {
      connectionId,
      ...parsed.data,
    });
    if (result.state === "connection_not_found") {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }
    if (result.state === "template_not_found") {
      return Response.json({ error: "Active template version not found." }, { status: 404 });
    }
    if (result.state === "invalid_source_path") {
      return Response.json({ error: "A mapping refers to a field not present in the selected template." }, { status: 422 });
    }
    if (result.state === "lookup_table_not_found") {
      return Response.json({ error: "A referenced lookup table is not available in this workspace." }, { status: 404 });
    }
    return Response.json(result.mapping, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to save connector mapping.", error);
    return Response.json({ error: "Unable to save connector mapping." }, { status: 500 });
  }
}
