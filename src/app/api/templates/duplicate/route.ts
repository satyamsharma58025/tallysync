import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, desc, eq } from "drizzle-orm";
import { join } from "node:path";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { templates, tenants } from "@/db/schema";
import { templateFormatSchema } from "@/templates/template-format";

const requestSchema = z.object({
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  version: z.number().int().positive(),
  mode: z.enum(["use", "customize"]),
}).strict();

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsedBody = requestSchema.safeParse(body);
    if (!parsedBody.success) {
      return Response.json({ error: "Select a valid system template." }, { status: 400 });
    }

    const source = await readFile(
      join(process.cwd(), "templates", parsedBody.data.key, "template.json"),
      "utf8",
    );
    const asset = templateFormatSchema.parse(JSON.parse(source) as unknown);
    if (asset.version !== parsedBody.data.version) {
      return Response.json({ error: "That template version is no longer available." }, { status: 404 });
    }

    const created = await withTenant(actor.tenantId, async (tx) => {
      await tx.select({ id: tenants.id }).from(tenants)
        .where(eq(tenants.id, actor.tenantId))
        .for("update");
      const [latest] = await tx.select({ version: templates.version })
        .from(templates).where(and(
          eq(templates.tenantId, actor.tenantId),
          eq(templates.key, asset.key),
        )).orderBy(desc(templates.version)).limit(1).for("update");
      const version = (latest?.version ?? 0) + 1;
      const [template] = await tx.insert(templates).values({
        id: randomUUID(),
        tenantId: actor.tenantId,
        key: asset.key,
        version,
        sourceTemplateVersion: asset.version,
        jsonSchema: asset.schema,
        rules: asset.validationRules,
        status: parsedBody.data.mode === "use" ? "active" : "draft",
      }).returning({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        status: templates.status,
      });
      if (!template) throw new Error("Unable to create the workspace template.");
      return template;
    });

    return Response.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof Error && error.message.includes("ENOENT")) {
      return Response.json({ error: "System template not found." }, { status: 404 });
    }
    console.error("Unable to copy system template.", error);
    return Response.json({ error: "Unable to copy system template." }, { status: 500 });
  }
}
