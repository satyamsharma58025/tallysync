import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { scoreEvaluation } from "../eval/score";
import { templateFormatSchema } from "../src/templates/template-format";

interface GoldenDocument {
  id: string;
  document?: string;
  pages?: Array<{ text: string }>;
  expected: unknown;
}

interface Prediction {
  id: string;
  result: unknown;
}

function matchesTemplate(id: string, key: string) {
  const prefix = key === "generic-table" ? "generic" : key;
  return id.startsWith(`${prefix}-`);
}

async function main() {
  const root = process.cwd();
  const [golden, predictions] = await Promise.all([
    readFile(join(root, "eval", "benchmark.json"), "utf8"),
    readFile(join(root, "eval", "predictions.json"), "utf8"),
  ]);
  const cases = JSON.parse(golden) as GoldenDocument[];
  const results = JSON.parse(predictions) as Prediction[];
  const templateRoot = join(root, "templates");

  const directories = await readdir(templateRoot, { withFileTypes: true });
  for (const directory of directories.filter((entry) => entry.isDirectory())) {
    const key = directory.name;
    const sourcePath = join(templateRoot, key, "template.json");
    const template = templateFormatSchema.parse(JSON.parse(
      await readFile(sourcePath, "utf8"),
    ) as unknown);
    const templateCases = cases.filter((testCase) => matchesTemplate(testCase.id, key));
    const templatePredictions = results.filter((prediction) => matchesTemplate(prediction.id, key));
    const metrics = scoreEvaluation(templateCases.map((testCase) => ({
      id: testCase.id,
      document: testCase.document ?? testCase.pages?.map((page) => page.text).join("\n") ?? "",
      expected: testCase.expected,
    })), templatePredictions);
    const updated = {
      ...template,
      accuracyBadge: {
        status: templateCases.length >= 3 && metrics.f1 >= 0.9 ? "verified" as const : "beta" as const,
        fieldF1: templateCases.length ? metrics.f1 : null,
        source: "snapshot" as const,
      },
    };
    await writeFile(sourcePath, `${JSON.stringify(updated, null, 2)}\n`);
    console.info(`${key}: ${(metrics.f1 * 100).toFixed(2)}% snapshot field F1 (${updated.accuracyBadge.status}).`);
  }
}

void main().catch((error: unknown) => {
  console.error("Template accuracy badges could not be updated.", error);
  process.exitCode = 1;
});
