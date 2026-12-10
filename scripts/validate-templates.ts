import { readdir, readFile } from "node:fs/promises";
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
  const root = join(process.cwd(), "templates");
  const directories = await readdir(root, { withFileTypes: true });
  const [goldenSource, predictionSource] = await Promise.all([
    readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
    readFile(join(process.cwd(), "eval", "predictions.json"), "utf8"),
  ]);
  const golden = JSON.parse(goldenSource) as GoldenDocument[];
  const predictions = JSON.parse(predictionSource) as Prediction[];
  let count = 0;
  for (const directory of directories.filter((entry) => entry.isDirectory())) {
    const templateDirectory = join(root, directory.name);
    const source = JSON.parse(
      await readFile(join(templateDirectory, "template.json"), "utf8"),
    ) as unknown;
    const template = templateFormatSchema.parse(source);
    if (template.key !== directory.name) {
      throw new Error(`Template directory "${directory.name}" does not match key "${template.key}".`);
    }
    const sample = JSON.parse(
      await readFile(join(templateDirectory, template.sampleFile), "utf8"),
    ) as unknown;
    if (JSON.stringify(sample) !== JSON.stringify(template.expectedOutput)) {
      throw new Error(`Template "${template.key}" expected output differs from its synthetic sample.`);
    }
    const cases = golden.filter((testCase) => matchesTemplate(testCase.id, template.key));
    if (cases.length < 3) {
      throw new Error(`Template "${template.key}" needs at least three evaluation documents; found ${cases.length}.`);
    }
    const metrics = scoreEvaluation(cases.map((testCase) => ({
      id: testCase.id,
      document: testCase.document ?? testCase.pages?.map((page) => page.text).join("\n") ?? "",
      expected: testCase.expected,
    })), predictions.filter((prediction) => matchesTemplate(prediction.id, template.key)));
    const expectedStatus = metrics.f1 >= 0.9 ? "verified" : "beta";
    if (template.accuracyBadge.status !== expectedStatus
      || template.accuracyBadge.source !== "snapshot"
      || template.accuracyBadge.fieldF1 === null
      || Math.abs(template.accuracyBadge.fieldF1 - metrics.f1) > 1e-12) {
      throw new Error(`Template "${template.key}" has a stale snapshot accuracy badge; run npm run templates:badges.`);
    }
    count += 1;
  }
  if (!count) throw new Error("No template assets were found.");
  console.info(`Validated ${count} template assets.`);
}

void main().catch((error: unknown) => {
  console.error("Template validation failed.", error);
  process.exitCode = 1;
});
