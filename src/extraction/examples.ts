import type { PreprocessedDocument } from "./types";

export interface ExtractionExample {
  sourceText: string;
  expectedOutput: unknown;
}

function terms(value: string) {
  return new Set(value.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
}

export function selectRelevantExamples<T extends ExtractionExample>(
  candidates: readonly T[],
  document: PreprocessedDocument,
  limit = 3,
): T[] {
  const documentTerms = terms(document.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join(" "));
  return candidates
    .map((example, index) => {
      const exampleTerms = terms(example.sourceText);
      let overlap = 0;
      for (const term of exampleTerms) {
        if (documentTerms.has(term)) overlap += 1;
      }
      const score = overlap / Math.max(1, documentTerms.size + exampleTerms.size - overlap);
      return { example, index, score };
    })
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, Math.max(0, limit))
    .map(({ example }) => example);
}
