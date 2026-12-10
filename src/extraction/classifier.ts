import type {
  ExtractionProvider,
  ExtractionTemplate,
  PreprocessedDocument,
  ProviderUsage,
} from "./types";

export interface TemplateSuggestion {
  templateId: string;
  templateKey: string;
  version: number;
  confidence: number;
}

export type ClassificationDecision =
  | {
    status: "classified";
    selected: TemplateSuggestion;
    suggestions: TemplateSuggestion[];
    usage: ProviderUsage;
  }
  | {
    status: "needs_template";
    suggestions: TemplateSuggestion[];
    usage: ProviderUsage;
  };

const noUsage: ProviderUsage = { inputTokens: 0, outputTokens: 0 };

export async function classifyDocumentAmongTemplates(
  document: PreprocessedDocument,
  templates: ExtractionTemplate[],
  provider: ExtractionProvider,
  threshold = 0.75,
): Promise<ClassificationDecision> {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error("Classification threshold must be between zero and one.");
  }

  let results: Array<{
    template: ExtractionTemplate;
    result: { templateKey: string; confidence: number };
  }>;
  let usage = noUsage;
  if (provider.classifyAmong) {
    const multiResult = await provider.classifyAmong(document, templates);
    usage = multiResult.usage;
    results = multiResult.suggestions.flatMap((suggestion) => {
      const template = templates.find((candidate) => candidate.id === suggestion.templateId);
      return template
        ? [{ template, result: { templateKey: template.key, confidence: suggestion.confidence } }]
        : [];
    });
  } else {
    const individualResults = await Promise.all(templates.map(async (template) => ({
      template,
      result: await provider.classify(document, template),
    })));
    usage = individualResults.reduce<ProviderUsage>((total, { result }) => ({
      inputTokens: total.inputTokens + result.usage.inputTokens,
      outputTokens: total.outputTokens + result.usage.outputTokens,
    }), noUsage);
    results = individualResults.map(({ template, result }) => ({
      template,
      result: { templateKey: result.templateKey, confidence: result.confidence },
    }));
  }
  const ranked = results
    .filter(({ template, result }) =>
      result.templateKey === template.key
      && Number.isFinite(result.confidence)
      && result.confidence > 0)
    .map(({ template, result }): TemplateSuggestion => ({
      templateId: template.id,
      templateKey: template.key,
      version: template.version,
      confidence: Math.max(0, Math.min(1, result.confidence)),
    }))
    .sort((left, right) => right.confidence - left.confidence
      || left.templateKey.localeCompare(right.templateKey))
    .slice(0, 3);
  const selected = ranked[0];
  if (selected && selected.confidence >= threshold) {
    return { status: "classified", selected, suggestions: ranked, usage };
  }
  return { status: "needs_template", suggestions: ranked, usage };
}
