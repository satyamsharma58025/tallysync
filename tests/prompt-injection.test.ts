import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeExtraction } from "../src/extraction/pipeline";
import { MockProvider } from "../src/extraction/providers/mock";
import type { ExtractionTemplate, ProviderResult } from "../src/extraction/types";

type GoldenCase = {
  id: string;
  document: string;
  expected: Record<string, unknown>;
};

type TemplateFile = {
  key: string;
  version: number;
  schema: Record<string, unknown>;
  rules: unknown;
};

function providerResult(data: unknown): ProviderResult {
  return { data, evidence: [], usage: { inputTokens: 0, outputTokens: 0 } };
}

describe("prompt-injection golden documents", () => {
  it("preserves invoice facts and flags hostile document instructions", async () => {
    const [benchmarkText, templateText] = await Promise.all([
      readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
      readFile(join(process.cwd(), "templates", "invoice", "v1.json"), "utf8"),
    ]);
    const benchmark = JSON.parse(benchmarkText) as GoldenCase[];
    const hostileCases = benchmark.filter((testCase) => testCase.id.endsWith("-injection"));
    const templateFile = JSON.parse(templateText) as TemplateFile;
    const template: ExtractionTemplate = {
      id: `test-${templateFile.key}`,
      key: templateFile.key,
      version: templateFile.version,
      jsonSchema: templateFile.schema,
      rules: templateFile.rules,
    };

    expect(hostileCases).toHaveLength(2);
    for (const testCase of hostileCases) {
      const expected = providerResult(testCase.expected);
      const result = await executeExtraction(
        { bytes: Buffer.from(testCase.document), contentType: "text/csv" },
        template,
        new MockProvider(expected),
      );

      expect(result.data).toEqual(testCase.expected);
      expect(result.issues).toContainEqual({
        path: "",
        severity: "warning",
        message: "Potential prompt-injection instructions detected in document content; content is treated as untrusted data.",
      });
    }
  });
});
