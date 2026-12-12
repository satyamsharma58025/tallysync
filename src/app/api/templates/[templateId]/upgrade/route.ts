import { createHash, randomUUID } from "node:crypto";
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
import { getRedisConnection } from "@/queue/connection";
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

const upgradeRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview") }).strict(),
  z.object({ action: z.literal("apply"), previewId: z.uuid() }).strict(),
]);
const evaluationSchema = z.object({
  truePositives: z.number().int(),
  falsePositives: z.number().int(),
  falseNegatives: z.number().int(),
  precision: z.number(),
  recall: z.number(),
  f1: z.number(),
  documents: z.number().int(),
});
const changeSchema = z.object({
  type: z.enum(["added", "removed", "renamed", "type_changed", "required_changed", "rules_changed"]),
  path: z.string(),
  previousPath: z.string().optional(),
  details: z.string(),
  breaking: z.boolean(),
});
const affectedMappingSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  connection: z.string(),
  affectedPaths: z.array(z.string()),
});
const previewDataSchema = z.object({
  templateId: z.string(),
  templateVersion: z.number().int(),
  sourceTemplateVersion: z.number().int(),
  assetVersion: z.number().int(),
  assetHash: z.string(),
  benchmarkHash: z.string(),
  mappingHash: z.string(),
  before: evaluationSchema,
  after: evaluationSchema,
  breaking: z.boolean(),
  changes: z.array(changeSchema),
  affectedMappings: z.array(affectedMappingSchema),
}).strict();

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

async function affectedMappingSnapshot(
  tenantId: string,
  templateId: string,
  templateVersion: number,
  changes: Array<{ path: string; previousPath?: string }>,
) {
  const existingMappings = await withTenant(tenantId, (tx) =>
    tx.select({
      id: mappings.id,
      version: mappings.version,
      rules: mappings.rules,
      connectionName: connections.name,
    }).from(mappings).innerJoin(connections, and(
      eq(connections.id, mappings.connectionId),
      eq(connections.tenantId, mappings.tenantId),
    )).where(and(
      eq(mappings.tenantId, tenantId),
      eq(mappings.templateId, templateId),
      eq(mappings.templateVersion, templateVersion),
    )),
  );
  const affectedMappings = existingMappings.flatMap((mapping) => {
    const parsedRules = mappingRulesSchema.safeParse(mapping.rules);
    if (!parsedRules.success) return [];
    const affectedPaths = mappingPathsAffected(
      changes,
      parsedRules.data.flatMap((rule) => rule.sourcePath ? [rule.sourcePath] : []),
    );
    return affectedPaths.length
      ? [{ id: mapping.id, version: mapping.version, connection: mapping.connectionName, affectedPaths }]
      : [];
  }).sort((left, right) => left.id.localeCompare(right.id));
  const mappingHash = createHash("sha256")
    .update(JSON.stringify(existingMappings
      .map((mapping) => ({ id: mapping.id, version: mapping.version, rules: mapping.rules }))
      .sort((left, right) => left.id.localeCompare(right.id))))
    .digest("hex");
  return { affectedMappings, mappingHash };
}

export async function POST(request: Request, { params }: RouteContext) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsedRequest = upgradeRequestSchema.safeParse(body);
    if (!parsedRequest.success) {
      return Response.json({ error: "Choose preview or apply with a valid previewId." }, { status: 400 });
    }
    const action = parsedRequest.data.action;
    if (action === "preview" && !env.CLAUDE_API_KEY) {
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
    const assetBytes = await readFile(sourcePath);
    const assetHash = createHash("sha256").update(assetBytes).digest("hex");
    const asset = templateFormatSchema.parse(JSON.parse(assetBytes.toString("utf8")) as unknown);
    if (asset.version <= current.sourceTemplateVersion) {
      return Response.json({ error: "No newer system-template version is available." }, { status: 409 });
    }
    const benchmarkBytes = await readFile(join(process.cwd(), "eval", "benchmark.json"));
    const benchmarkHash = createHash("sha256").update(benchmarkBytes).digest("hex");
    const benchmark = z.array(caseSchema).parse(JSON.parse(benchmarkBytes.toString("utf8")) as unknown);
    const testCases = benchmark.filter((item) => caseTemplateKey(item) === current.key);
    if (testCases.length < 3) {
      return Response.json({ error: "At least three matching synthetic evaluation documents are required." }, { status: 409 });
    }

    let previewId: string | undefined;
    let preview: z.infer<typeof previewDataSchema>;
    if (action === "preview") {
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
      const diff = diffTemplateVersions(current.jsonSchema, current.rules, asset.schema, asset.validationRules);
      const { affectedMappings, mappingHash } = await affectedMappingSnapshot(
        actor.tenantId,
        current.id,
        current.version,
        diff.changes,
      );
      preview = {
        templateId: current.id,
        templateVersion: current.version,
        sourceTemplateVersion: current.sourceTemplateVersion,
        assetVersion: asset.version,
        assetHash,
        benchmarkHash,
        mappingHash,
        before,
        after,
        breaking: diff.breaking,
        changes: diff.changes,
        affectedMappings,
      };
      const validatedPreview = previewDataSchema.safeParse(preview);
      if (!validatedPreview.success) throw new Error("Upgrade preview could not be validated.");
      const gate = templateUpgradeGate(before.f1, after.f1);
      if (gate.allowed) {
        previewId = randomUUID();
        await getRedisConnection().set(
          `template-upgrade-preview:${actor.tenantId}:${actor.userId}:${previewId}`,
          JSON.stringify(validatedPreview.data),
          "EX",
          600,
        );
      }
      return Response.json({
        previewId,
        allowed: gate.allowed,
        expiresInSeconds: gate.allowed ? 600 : undefined,
        before,
        after,
        breaking: diff.breaking,
        changes: diff.changes,
        affectedMappings,
        ...(!gate.allowed
          ? { error: "Upgrade blocked because synthetic evaluation F1 dropped by more than two points." }
          : {}),
      });
    }

    const redisKey = `template-upgrade-preview:${actor.tenantId}:${actor.userId}:${parsedRequest.data.previewId}`;
    const cachedPreview = await getRedisConnection().getdel(redisKey);
    let cachedValue: unknown;
    try {
      cachedValue = cachedPreview ? JSON.parse(cachedPreview) as unknown : undefined;
    } catch {
      cachedValue = undefined;
    }
    const parsedPreview = previewDataSchema.safeParse(cachedValue);
    if (
      !parsedPreview.success
      || parsedPreview.data.templateId !== current.id
      || parsedPreview.data.templateVersion !== current.version
      || parsedPreview.data.sourceTemplateVersion !== current.sourceTemplateVersion
      || parsedPreview.data.assetVersion !== asset.version
      || parsedPreview.data.assetHash !== assetHash
      || parsedPreview.data.benchmarkHash !== benchmarkHash
      || !templateUpgradeGate(parsedPreview.data.before.f1, parsedPreview.data.after.f1).allowed
    ) {
      return Response.json({ error: "Upgrade preview expired or is no longer current; review it again." }, { status: 409 });
    }
    const currentMappingSnapshot = await affectedMappingSnapshot(
      actor.tenantId,
      current.id,
      current.version,
      parsedPreview.data.changes,
    );
    if (parsedPreview.data.mappingHash !== currentMappingSnapshot.mappingHash) {
      return Response.json({ error: "Mappings changed during upgrade review; create a new preview." }, { status: 409 });
    }
    preview = parsedPreview.data;
    const upgraded = await withTenant(actor.tenantId, async (tx) => {
      const [locked] = await tx.select({
        id: templates.id,
        version: templates.version,
        sourceTemplateVersion: templates.sourceTemplateVersion,
      }).from(templates).where(eq(templates.id, current.id)).for("update");
      if (
        !locked
        || locked.version !== current.version
        || locked.sourceTemplateVersion !== current.sourceTemplateVersion
      ) {
        return null;
      }
      const [latest] = await tx.select({
        version: templates.version,
        sourceTemplateVersion: templates.sourceTemplateVersion,
      })
        .from(templates).where(and(
          eq(templates.tenantId, actor.tenantId),
          eq(templates.key, current.key),
        )).orderBy(desc(templates.version)).limit(1).for("update");
      if (
        !latest
        || latest.version !== current.version
        || latest.sourceTemplateVersion === asset.version
      ) return null;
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
          beforeF1: preview.before.f1,
          afterF1: preview.after.f1,
        },
      });
      return created;
    });
    if (!upgraded) {
      return Response.json({ error: "Template changed during upgrade review; create a new preview." }, { status: 409 });
    }
    return Response.json({
      template: upgraded,
      before: preview.before,
      after: preview.after,
      breaking: preview.breaking,
      changes: preview.changes,
      affectedMappings: preview.affectedMappings,
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to evaluate template upgrade.", error);
    return Response.json({ error: "Unable to evaluate template upgrade." }, { status: 500 });
  }
}
