import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type GoldenCase = {
  id: string;
  document?: string;
  pages?: Array<{ text: string; scan?: boolean }>;
  expected: unknown;
};

describe("synthetic live evaluation set", () => {
  it("contains at least 30 template-labeled golden documents", async () => {
    const cases = JSON.parse(
      await readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
    ) as GoldenCase[];
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(new Set(cases.map((testCase) => testCase.id)).size).toBe(cases.length);
    expect(cases.every((testCase) => testCase.document || testCase.pages?.length)).toBe(true);
    expect(cases.some((testCase) => testCase.id.startsWith("invoice-"))).toBe(true);
    expect(cases.some((testCase) => testCase.id.startsWith("receipt-"))).toBe(true);
    expect(cases.some((testCase) => testCase.id.startsWith("generic-"))).toBe(true);
  });

  it("includes scan, multi-page, currency and non-English coverage", async () => {
    const cases = JSON.parse(
      await readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
    ) as GoldenCase[];
    expect(cases.some((testCase) => testCase.pages?.some((page) => page.scan))).toBe(true);
    expect(cases.some((testCase) => (testCase.pages?.length ?? 0) > 1)).toBe(true);
    expect(JSON.stringify(cases)).toMatch(/"currency":"(EUR|CAD|MXN|CHF|BRL)"/);
    expect(JSON.stringify(cases)).toMatch(/[^\x00-\x7F]/);
  });
});
