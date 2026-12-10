import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { templates, tenants } from "@/db/schema";
import { customTemplateRequestSchema } from "@/templates/custom-template";

function templateKey(title: string) {
  const key = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  return key || "custom-template";
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsed = customTemplateRequestSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Provide a title, description, group, and valid unique fields." }, { status: 400 });
    }

    const { fields, ...details } = parsed.data;
    const key = templateKey(details.title);
    const properties = Object.fromEntries(fields.map((field) => {
      const { key: fieldKey, type, description } = field;
      const schemaType = type === "date" || type === "enum" ? "string" : type;
      return [fieldKey, {
        type: schemaType,
        ...(type === "date" ? { format: "date" } : {}),
        ...(type === "enum" ? { enum: field.enumValues } : {}),
        description,
      }];
    }));
    const required = fields.filter((field) => field.required).map((field) => field.key);
    const jsonSchema = {
      title: details.title,
      description: details.description,
      functionGroup: details.functionGroup,
      type: "object",
      properties,
      required,
      additionalProperties: false,
    };
    const rules = required.map((path) => ({
      type: "required",
      path,
      severity: "error",
      message: `${path.replaceAll("_", " ")} is required.`,
    }));

    const created = await withTenant(actor.tenantId, async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants)
        .where(eq(tenants.id, actor.tenantId))
        .for("update");
      const [latest] = await tx.select({ version: templates.version })
        .from(templates).where(and(
          eq(templates.tenantId, actor.tenantId),
          eq(templates.key, key),
        )).orderBy(desc(templates.version)).limit(1).for("update");
      const [template] = await tx.insert(templates).values({
        id: randomUUID(),
        tenantId: actor.tenantId,
        key,
        version: (latest?.version ?? 0) + 1,
        jsonSchema,
        rules,
        status: "draft",
      }).returning({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        status: templates.status,
      });
      if (!template) throw new Error("Unable to save the custom template.");
      return template;
    });

    return Response.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to save custom template.", error);
    return Response.json({ error: "Unable to save custom template." }, { status: 500 });
  }
}
