import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { templateExamples, templates, tenants } from "@/db/schema";
import {
  buildCustomTemplateSchema,
  customTemplateSaveSchema,
} from "@/templates/custom-template";

function templateKey(title: string) {
  const key = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100);
  return key || "custom-template";
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsed = customTemplateSaveSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Provide a title, description, group, and valid unique fields." }, { status: 400 });
    }

    const key = templateKey(parsed.data.title);
    const { jsonSchema, rules } = buildCustomTemplateSchema(parsed.data);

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
      if (parsed.data.examples.length) {
        await tx.insert(templateExamples).values(parsed.data.examples.map((example) => ({
          tenantId: actor.tenantId,
          templateId: template.id,
          templateVersion: template.version,
          sourceHash: example.sourceHash,
          sourceText: example.sourceText,
          expectedOutput: example.expectedOutput,
        })));
      }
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
