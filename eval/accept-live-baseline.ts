import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { liveBaselineSchema } from "./live-baseline";

const reportSchema = z.object({
  evaluatedAt: z.string().datetime(),
  byTemplate: z.array(z.object({
    template: z.string().min(1),
    f1: z.number().min(0).max(1),
  })).min(1),
});

async function main() {
  const date = process.argv[2];
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error("Provide the live report date, for example: npm run eval:accept-live -- 2026-12-10");
  }
  const root = process.cwd();
  const reportPath = join(root, "eval", "results", `${date}.json`);
  const [reportSource, baselineSource] = await Promise.all([
    readFile(reportPath, "utf8"),
    readFile(join(root, "eval", "live-baseline.json"), "utf8"),
  ]);
  const report = reportSchema.parse(JSON.parse(reportSource) as unknown);
  const baseline = liveBaselineSchema.parse(JSON.parse(baselineSource) as unknown);
  const templates = Object.fromEntries(report.byTemplate.map(({ template, f1 }) => [template, f1]));
  await writeFile(join(root, "eval", "live-baseline.json"), `${JSON.stringify({
    version: 1,
    acceptedAt: report.evaluatedAt,
    templates: { ...baseline.templates, ...templates },
  }, null, 2)}\n`);
  console.info(`Accepted ${report.byTemplate.length} live template baselines from ${date}.`);
}

void main().catch((error: unknown) => {
  console.error("Live evaluation baseline could not be accepted.", error);
  process.exitCode = 1;
});
