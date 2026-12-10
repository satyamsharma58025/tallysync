import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { scoreEvaluation } from "./score";

const goldenSchema = z.array(z.object({
  id: z.string().min(1),
  document: z.string().min(1).optional(),
  pages: z.array(z.object({
    text: z.string().min(1),
    scan: z.boolean().optional(),
  })).min(1).optional(),
  expected: z.unknown(),
}));
const predictionSchema = z.array(z.object({
  id: z.string().min(1),
  result: z.unknown(),
}));
const baselineSchema = z.object({ f1: z.number().min(0).max(1) });
const ALLOWED_ACCURACY_DROP = 0.02;

async function loadJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}

async function main() {
  const root = process.cwd();
  const [golden, predictions, baseline] = await Promise.all([
    loadJson(join(root, "eval", "benchmark.json")),
    loadJson(join(root, "eval", "predictions.json")),
    loadJson(join(root, "eval", "baseline.json")),
  ]);
  const cases = goldenSchema.parse(golden);
  const results = predictionSchema.parse(predictions);
  const previous = baselineSchema.parse(baseline);
  if (cases.length < 30) throw new Error(`Expected at least 30 golden documents, found ${cases.length}.`);

  const metrics = scoreEvaluation(cases.map((testCase) => ({
    ...testCase,
    document: testCase.document ?? testCase.pages?.map((page) => page.text).join("\n") ?? "",
  })), results);
  console.log([
    `Field precision: ${(metrics.precision * 100).toFixed(2)}%`,
    `Field recall: ${(metrics.recall * 100).toFixed(2)}%`,
    `Field F1: ${(metrics.f1 * 100).toFixed(2)}%`,
    `Fields: ${metrics.truePositives} TP, ${metrics.falsePositives} FP, ${metrics.falseNegatives} FN`,
  ].join("\n"));

  if (metrics.f1 < previous.f1 - ALLOWED_ACCURACY_DROP) {
    throw new Error(
      `Evaluation F1 dropped by more than ${ALLOWED_ACCURACY_DROP * 100} points from the ${previous.f1 * 100}% baseline.`,
    );
  }
}

void main().catch((error: unknown) => {
  console.error("Extraction evaluation failed.", error);
  process.exitCode = 1;
});
