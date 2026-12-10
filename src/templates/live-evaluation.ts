import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

const reportSchema = z.object({
  byTemplate: z.array(z.object({
    template: z.string(),
    templateVersion: z.number().int().positive(),
    f1: z.number().min(0).max(1),
  }).strict()),
}).strict();

export interface LiveTemplateAccuracy {
  templateVersion: number;
  f1: number;
}

export function liveTemplateAccuracyFromReport(
  report: unknown,
): Map<string, LiveTemplateAccuracy> {
  const parsed = reportSchema.parse(report);
  return new Map(parsed.byTemplate.map(({ template, templateVersion, f1 }) => [
    template,
    { templateVersion, f1 },
  ]));
}

export async function getLatestLiveTemplateAccuracy(): Promise<Map<string, LiveTemplateAccuracy>> {
  const resultsDirectory = join(process.cwd(), "eval", "results");
  let entries: string[];
  try {
    entries = await readdir(resultsDirectory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Map();
    throw error;
  }
  const latest = entries
    .filter((entry) => /^\d{4}-\d{2}-\d{2}\.json$/.test(entry))
    .sort()
    .at(-1);
  if (!latest) return new Map();
  return liveTemplateAccuracyFromReport(JSON.parse(
    await readFile(join(resultsDirectory, latest), "utf8"),
  ) as unknown);
}
