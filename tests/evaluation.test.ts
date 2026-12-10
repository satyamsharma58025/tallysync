import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreEvaluation } from "../eval/score";

describe("extraction evaluation harness", () => {
  it("scores the synthetic prediction fixtures against expected fields", async () => {
    const [benchmarkText, predictionsText] = await Promise.all([
      readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
      readFile(join(process.cwd(), "eval", "predictions.json"), "utf8"),
    ]);
    const benchmark = JSON.parse(benchmarkText) as Parameters<typeof scoreEvaluation>[0];
    const predictions = JSON.parse(predictionsText) as Parameters<typeof scoreEvaluation>[1];
    const metrics = scoreEvaluation(benchmark, predictions);

    expect(benchmark.length).toBeGreaterThanOrEqual(75);
    expect(metrics).toMatchObject({
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      f1: 1,
    });
    expect(metrics.truePositives).toBeGreaterThan(0);
  });

  it("counts wrong, missing, and unexpected fields as precision/recall errors", () => {
    const metrics = scoreEvaluation([{
      id: "sample",
      document: "synthetic",
      expected: { total: 10, currency: "USD" },
    }], [{
      id: "sample",
      result: { total: 11, extra: true },
    }]);

    expect(metrics).toMatchObject({
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 2,
      precision: 0,
      recall: 0,
      f1: 0,
    });
  });
});
