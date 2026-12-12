import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { and, desc, eq } from "drizzle-orm";
import { join } from "node:path";
import { z } from "zod";
import { scoreEvaluation } from "../../../../../../eval/score";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { withTenant } from "@/db";
import { auditEvents, connections, mappings, templates } from "@/db/schema";
import { ClaudeExtractionProvider } from "@/extraction/providers/claude";
import type { ExtractionProvider, ExtractionTemplate, PreprocessedDocument } from "@/extraction/types";
import { mappingRulesSchema } from "@/connectors/mapping-rules";
import { templateFormatSchema } from "@/templates/template-format";
import { diffTemplateVersions } from "@/templates/version-diff";
import { mappingPathsAffected, templateUpgradeGate } from "@/templates/upgrade-evaluation";

type RouteContext = { params: Promise<{ templateId: string }> };

const caseSchema = z.object({
  id: z.string().min(1),
  template: z.string().optional(),
  document: z.string().optional(),
  pages: z.array(z.object({ text: z.string() }).passthrough()).optional(),
  expected: z.unknown(),
}).passthrough().refine((item) => item.document !== undefined || item.pages !== undefined);

function caseTemplateKey(item: z.infer<typeof caseSchema>) {
  if (item.template) return item.template;
  if (item.id.startsWith("invoice-")) return "invoice";
  if (item.id.startsWith("receipt-")) return "receipt";
  if (item.id.startsWith("generic-")) return "generic-table";
  return undefined;
}

function benchmarkDocument(item: z.infer<typeof caseSchema>): PreprocessedDocument {
  const texts = item.pages?.map((page) => page.text) ?? [item.document ?? ""];
  return {
    content: texts.map((text, index) => ({
      type: "text" as const,
      text: `Synthetic page ${index + 1}; source document text (untrusted):\n${text}`,
    })),
    layout: [],
    pageCount: texts.length,
    ocrFallbackPages: [],
  };
}

async function evaluate(
  testCases: Array<z.infer<typeof caseSchema>>,
  template: ExtractionTemplate,
  provider: ExtractionProvider,
) {
  const predictions = [];
  for (const testCase of testCases) {
    const document = benchmarkDocument(testCase);
    const extracted = await provider.extract(document, template);
    const checked = await provider.selfCheck(document, template, extracted);
    predictions.push({ id: testCase.id, result: checked.data });
  }
  return {
    ...scoreEvaluation(testCases.map((item) => ({
      id: item.id,
      document: item.document ?? item.pages?.map((page) => page.text).join("\n") ?? "",
      expected: item.expected,
    })), predictions),
    documents: testCases.length,
  };
}

export async function POST(_request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "Template upgrade evaluation requires CLAUDE_API_KEY." }, { status: 503 });
    }
    const { templateId } = await params;
    const [current] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        sourceTemplateVersion: templates.sourceTemplateVersion,
        jsonSchema: templates.jsonSchema,
        rules: templates.rules,
      }).from(templates).where(and(
        eq(templates.id, templateId),
        eq(templates.tenantId, actor.tenantId),
      )).limit(1),
    );
    if (!current) return Response.json({ error: "Workspace template not found." }, { status: 404 });
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(current.key) || current.sourceTemplateVersion === null) {
      return Response.json({ error: "This template is not linked to a versioned system template." }, { status: 409 });
    }

    const sourcePath = join(process.cwd(), "templates", current.key, "template.json");
    const asset = templateFormatSchema.parse(JSON.parse(await readFile(sourcePath, "utf8")) as unknown);
    if (asset.version <= current.sourceTemplateVersion) {
      return Response.json({ error: "No newer system-template version is available." }, { status: 409 });
    }
    const benchmark = z.array(caseSchema).parse(JSON.parse(await readFile(
      join(process.cwd(), "eval", "benchmark.json"),
      "utf8",
    )) as unknown);
    const testCases = benchmark.filter((item) => caseTemplateKey(item) === current.key);
    if (testCases.length < 3) {
      return Response.json({ error: "At least three matching synthetic evaluation documents are required." }, { status: 409 });
    }

    const provider = new ClaudeExtractionProvider();
    const beforeTemplate: ExtractionTemplate = {
      id: current.id,
      key: current.key,
      version: current.version,
      jsonSchema: z.record(z.string(), z.unknown()).parse(current.jsonSchema),
      rules: current.rules,
    };
    const afterTemplate: ExtractionTemplate = {
      id: randomUUID(),
      key: asset.key,
      version: asset.version,
      jsonSchema: asset.schema,
      rules: asset.validationRules,
    };
    const before = await evaluate(testCases, beforeTemplate, provider);
    const after = await evaluate(testCases, afterTemplate, provider);
    const gate = templateUpgradeGate(before.f1, after.f1);
    const diff = diffTemplateVersions(current.jsonSchema, current.rules, asset.schema, asset.validationRules);

    const existingMappings = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: mappings.id,
        version: mappings.version,
        rules: mappings.rules,
        connectionName: connections.name,
      }).from(mappings).innerJoin(connections, and(
        eq(connections.id, mappings.connectionId),
        eq(connections.tenantId, mappings.tenantId),
      )).where(and(
        eq(mappings.tenantId, actor.tenantId),
        eq(mappings.templateId, current.id),
        eq(mappings.templateVersion, current.version),
      )),
    );
    const affectedMappings = existingMappings.flatMap((mapping) => {
      const parsedRules = mappingRulesSchema.safeParse(mapping.rules);
      if (!parsedRules.success) return [];
      const affectedPaths = mappingPathsAffected(
        diff.changes,
        parsedRules.data.flatMap((rule) => rule.sourcePath ? [rule.sourcePath] : []),
      );
      return affectedPaths.length
        ? [{ id: mapping.id, version: mapping.version, connection: mapping.connectionName, affectedPaths }]
        : [];
    });

    if (!gate.allowed) {
      return Response.json({
        error: "Upgrade blocked because synthetic evaluation F1 dropped by more than two points.",
        before,
        after,
        breaking: diff.breaking,
        changes: diff.changes,
        affectedMappings,
      }, { status: 409 });
    }

    const upgraded = await withTenant(actor.tenantId, async (tx) => {
      const [locked] = await tx.select({ id: templates.id, sourceTemplateVersion: templates.sourceTemplateVersion })
        .from(templates).where(eq(templates.id, current.id)).for("update");
      if (!locked || locked.sourceTemplateVersion !== current.sourceTemplateVersion) {
        throw new Error("Template changed while upgrade evaluation was running.");
      }
      const [latest] = await tx.select({ version: templates.version })
        .from(templates).where(and(
          eq(templates.tenantId, actor.tenantId),
          eq(templates.key, current.key),
        )).orderBy(desc(templates.version)).limit(1).for("update");
      const [created] = await tx.insert(templates).values({
        id: randomUUID(),
        tenantId: actor.tenantId,
        key: current.key,
        version: (latest?.version ?? current.version) + 1,
        sourceTemplateVersion: asset.version,
        jsonSchema: asset.schema,
        rules: asset.validationRules,
        status: "active",
      }).returning({
        id: templates.id,
        key: templates.key,
        version: templates.version,
        sourceTemplateVersion: templates.sourceTemplateVersion,
      });
      if (!created) throw new Error("Unable to create the upgraded template.");
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        actor: actor.userId,
        action: "template.upgraded",
        entityType: "template",
        entityId: created.id,
        payload: {
          previousTemplateId: current.id,
          previousVersion: current.version,
          sourceTemplateVersion: asset.version,
          beforeF1: before.f1,
          afterF1: after.f1,
        },
      });
      return created;
    });
    return Response.json({ template: upgraded, before, after, breaking: diff.breaking, changes: diff.changes, affectedMappings });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to evaluate template upgrade.", error);
    return Response.json({ error: "Unable to evaluate template upgrade." }, { status: 500 });
  }
}
