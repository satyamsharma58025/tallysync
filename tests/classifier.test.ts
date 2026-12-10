import { describe, expect, it } from "vitest";
import { classifyDocumentAmongTemplates } from "../src/extraction/classifier";
import { classificationCacheKey } from "../src/extraction/classification-cache";
import type {
  ExtractionProvider,
  ExtractionTemplate,
  PreprocessedDocument,
} from "../src/extraction/types";

const document: PreprocessedDocument = {
  content: [{ type: "text", text: "Synthetic document." }],
  layout: [],
  pageCount: 1,
  ocrFallbackPages: [],
};

const candidates: ExtractionTemplate[] = Array.from({ length: 5 }, (_, index) => ({
  id: `template-${index + 1}`,
  key: `template-${index + 1}`,
  version: 1,
  jsonSchema: { type: "object" },
  rules: [],
}));

function provider(scores: Record<string, number>, unknownKeys: string[] = []): ExtractionProvider {
  return {
    name: "test",
    model: "test",
    async classify(_document, template) {
      return {
        templateKey: unknownKeys.includes(template.key) ? "__unknown__" : template.key,
        confidence: scores[template.key] ?? 0,
        usage: { inputTokens: 2, outputTokens: 1 },
      };
    },
    async extract() {
      throw new Error("Not used by the classifier.");
    },
    async selfCheck() {
      throw new Error("Not used by the classifier.");
    },
  };
}

describe("multi-template classification", () => {
  it("selects only a valid top result at or above the confidence threshold", async () => {
    const result = await classifyDocumentAmongTemplates(document, candidates, provider({
      "template-1": 0.4,
      "template-2": 0.91,
      "template-3": 0.7,
      "template-4": 0.5,
    }));

    expect(result).toMatchObject({
      status: "classified",
      selected: { templateKey: "template-2", confidence: 0.91 },
      suggestions: [
        { templateKey: "template-2" },
        { templateKey: "template-3" },
        { templateKey: "template-4" },
      ],
      usage: { inputTokens: 10, outputTokens: 5 },
    });
  });

  it("routes low-confidence and unknown results to the needs-template queue", async () => {
    const result = await classifyDocumentAmongTemplates(
      document,
      candidates,
      provider({ "template-1": 0.74, "template-2": 0.9 }, ["template-2"]),
    );

    expect(result.status).toBe("needs_template");
    expect(result.suggestions).toEqual([
      { templateId: "template-1", templateKey: "template-1", version: 1, confidence: 0.74 },
    ]);
  });

  it("uses a batched provider response without confusing duplicate template keys", async () => {
    const duplicatedKey = candidates.map((candidate, index) => ({
      ...candidate,
      key: index < 2 ? "invoice" : candidate.key,
    }));
    const duplicateCandidate = duplicatedKey[1];
    if (!duplicateCandidate) throw new Error("Classifier test candidate is unavailable.");
    const batchedProvider: ExtractionProvider = {
      ...provider({}),
      async classifyAmong() {
        return {
          suggestions: [
            { templateId: duplicateCandidate.id, confidence: 0.88 },
            { templateId: "unknown-id", confidence: 1 },
          ],
          usage: { inputTokens: 7, outputTokens: 3 },
        };
      },
    };
    const result = await classifyDocumentAmongTemplates(document, duplicatedKey, batchedProvider);

    expect(result).toMatchObject({
      status: "classified",
      selected: { templateId: duplicateCandidate.id, templateKey: "invoice", confidence: 0.88 },
      usage: { inputTokens: 7, outputTokens: 3 },
    });
  });

  it("rejects invalid thresholds and returns no suggestions for no templates", async () => {
    await expect(classifyDocumentAmongTemplates(document, [], provider({})))
      .resolves.toMatchObject({ status: "needs_template", suggestions: [] });
    await expect(classifyDocumentAmongTemplates(document, [], provider({}), 1.1))
      .rejects.toThrow("between zero and one");
  });

  it("keys cached decisions by tenant, document hash, provider model and template versions", () => {
    const [first, second] = candidates;
    if (!first || !second) throw new Error("Classifier test candidates are unavailable.");
    const cacheKey = classificationCacheKey("tenant-a", "a".repeat(64), [first, second], 0.75, "model-a");
    expect(cacheKey).toBe(classificationCacheKey(
      "tenant-a",
      "a".repeat(64),
      [second, first],
      0.75,
      "model-a",
    ));
    expect(cacheKey).not.toBe(classificationCacheKey("tenant-b", "a".repeat(64), [first, second], 0.75, "model-a"));
    expect(cacheKey).not.toBe(classificationCacheKey("tenant-a", "b".repeat(64), [first, second], 0.75, "model-a"));
    expect(cacheKey).not.toBe(classificationCacheKey(
      "tenant-a",
      "a".repeat(64),
      [{ ...first, version: 2 }, second],
      0.75,
      "model-a",
    ));
  });
});
