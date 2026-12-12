import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import Link from "next/link";
import { redirect } from "next/navigation";
import { desc, eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { templates } from "@/db/schema";
import { getLatestLiveTemplateAccuracy } from "@/templates/live-evaluation";
import { templateFormatSchema } from "@/templates/template-format";
import { diffTemplateVersions } from "@/templates/version-diff";
import { TemplateGallery } from "./template-gallery";

export const instant = false;

export default async function TemplatesPage() {
  let actor;
  try {
    actor = await requireRole("owner", "admin", "reviewer", "uploader", "viewer");
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.status === 401) redirect("/sign-in");
      redirect("/app");
    }
    throw error;
  }

  const root = join(process.cwd(), "templates");
  const entries = await readdir(root, { withFileTypes: true });
  const liveAccuracyByTemplate = await getLatestLiveTemplateAccuracy();
  const systemTemplates = await Promise.all(entries
    .filter((entry) => entry.isDirectory())
    .map(async (entry) => {
      const source = await readFile(join(root, entry.name, "template.json"), "utf8");
      const template = templateFormatSchema.parse(JSON.parse(source) as unknown);
      const sample = JSON.parse(await readFile(
        join(root, entry.name, template.sampleFile),
        "utf8",
      )) as unknown;
      return {
        key: template.key,
        version: template.version,
        title: template.title,
        description: template.description,
        functionGroup: template.functionGroup,
        languages: template.languages,
        schema: template.schema,
        sample,
        liveF1: liveAccuracyByTemplate.get(template.key)?.templateVersion === template.version
          ? liveAccuracyByTemplate.get(template.key)?.f1 ?? null
          : null,
      };
    }));

  const workspaceTemplates = await withTenant(actor.tenantId, (tx) =>
    tx.select({
      id: templates.id,
      key: templates.key,
      version: templates.version,
      sourceTemplateVersion: templates.sourceTemplateVersion,
      jsonSchema: templates.jsonSchema,
      rules: templates.rules,
      status: templates.status,
    }).from(templates).where(eq(templates.tenantId, actor.tenantId))
      .orderBy(desc(templates.createdAt)),
  );
  const workspaceTemplateCards = workspaceTemplates.map((template) => {
    const previous = workspaceTemplates
      .filter((candidate) =>
        candidate.key === template.key && candidate.version < template.version,
      )
      .sort((left, right) => right.version - left.version)[0];
    return {
      ...template,
      upgradeAvailable: template.sourceTemplateVersion !== null
        && (systemTemplates.find((system) => system.key === template.key)?.version ?? 0)
          > template.sourceTemplateVersion
        ? systemTemplates.find((system) => system.key === template.key)?.version ?? null
        : null,
      versionDiff: previous
        ? {
          previousVersion: previous.version,
          ...diffTemplateVersions(
            previous.jsonSchema,
            previous.rules,
            template.jsonSchema,
            template.rules,
          ),
        }
        : null,
    };
  });

  return (
    <main className="app-content">
      <div className="app-heading">
        <div><p>EXTRACTION SCHEMAS</p><h1>Template gallery</h1></div>
        {(actor.role === "owner" || actor.role === "admin") && (
          <Link className="app-primary" href="/app/templates/new">Create template</Link>
        )}
      </div>
      <TemplateGallery
        systemTemplates={systemTemplates}
        workspaceTemplates={workspaceTemplateCards.map((template) => ({
          id: template.id,
          key: template.key,
          version: template.version,
          schema: template.jsonSchema,
          status: template.status,
          upgradeAvailable: template.upgradeAvailable,
          versionDiff: template.versionDiff,
        }))}
        canManage={actor.role === "owner" || actor.role === "admin"}
      />
    </main>
  );
}
