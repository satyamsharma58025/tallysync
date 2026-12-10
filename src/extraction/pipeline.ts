import { z } from "zod";
import { buildExtractedFields, runSelfChecks } from "./checks";
import { selectRelevantExamples } from "./examples";
import { preprocessDocument } from "./preprocess";
import { hasPromptInjectionIndicators } from "./prompt-safety";
import type {
  DocumentInput,
  ExtractionProvider,
  ExtractionTemplate,
  PipelineResult,
  ValidationIssue,
} from "./types";

export const EXTRACTION_PROMPT_VERSION = "extract-v2";

const evidenceSchema = z.array(z.object({
  path: z.string(),
  page: z.number().int().positive(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  sourceText: z.string(),
  confidence: z.number(),
}));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function executeExtraction(
  input: DocumentInput,
  template: ExtractionTemplate,
  provider: ExtractionProvider,
): Promise<PipelineResult> {
  const document = await preprocessDocument(input);
  const extractionTemplate = {
    ...template,
    examples: selectRelevantExamples(template.examples ?? [], document),
  };
  const classification = await provider.classify(document, template);
  const initial = await provider.extract(document, extractionTemplate);
  const checked = await provider.selfCheck(document, extractionTemplate, initial);

  if (!isRecord(checked.data)) throw new Error("Extraction provider returned a non-object result.");
  const evidence = evidenceSchema.safeParse(checked.evidence);
  if (!evidence.success) throw new Error("Extraction provider returned invalid field evidence.");

  const issues: ValidationIssue[] = runSelfChecks(checked.data, template);
  if (hasPromptInjectionIndicators(document.content)) {
    issues.push({
      path: "",
      severity: "warning",
      message: "Potential prompt-injection instructions detected in document content; content is treated as untrusted data.",
    });
  }
  if (classification.templateKey !== template.key) {
    issues.push({
      path: "",
      severity: "warning",
      message: "The document may not match the selected template.",
    });
  }
  if (!Number.isFinite(classification.confidence) || classification.confidence < 0.5) {
    issues.push({
      path: "",
      severity: "warning",
      message: "Document classification confidence is low.",
    });
  }

  return {
    data: checked.data,
    fields: buildExtractedFields(
      checked.data,
      evidence.data,
      document.layout,
      document.pageCount,
      issues,
    ),
    issues,
    inputTokens: classification.usage.inputTokens
      + initial.usage.inputTokens
      + checked.usage.inputTokens,
    outputTokens: classification.usage.outputTokens
      + initial.usage.outputTokens
      + checked.usage.outputTokens,
    promptVersion: EXTRACTION_PROMPT_VERSION,
    pageCount: document.pageCount,
    ocrFallbackPages: document.ocrFallbackPages,
  };
}
