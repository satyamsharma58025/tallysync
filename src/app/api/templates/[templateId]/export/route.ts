import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { templates } from "@/db/schema";
import { customTemplateFromSchema, customTemplateInterchangeSchema } from "@/templates/custom-template";

type RouteContext = { params: Promise<{ templateId: string }> };

export async function GET(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    const { templateId } = await params;
    const [template] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        key: templates.key,
        version: templates.version,
        jsonSchema: templates.jsonSchema,
      }).from(templates).where(eq(templates.id, templateId)).limit(1),
    );
    if (!template) return Response.json({ error: "Template not found." }, { status: 404 });

    const parsedTemplate = customTemplateFromSchema(template.jsonSchema);
    if (!parsedTemplate.success) {
      return Response.json(
        { error: "This template uses fields that the custom-template interchange format cannot represent." },
        { status: 409 },
      );
    }

    const exported = customTemplateInterchangeSchema.parse({
      format: "tallysync.custom-template",
      formatVersion: 1,
      template: parsedTemplate.data,
    });
    const filename = `${template.key}-v${template.version}.json`;
    return new Response(JSON.stringify(exported, null, 2), {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to export workspace template.", error);
    return Response.json({ error: "Unable to export workspace template." }, { status: 500 });
  }
}
