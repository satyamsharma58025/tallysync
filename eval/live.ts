import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";
import { z } from "zod";
import { executeExtraction } from "../src/extraction/pipeline";
import { scoreEvaluation } from "./score";
import { compareLiveBaseline, liveBaselineSchema } from "./live-baseline";
import { ClaudeExtractionProvider } from "../src/extraction/providers/claude";
import type { ExtractionTemplate } from "../src/extraction/types";
import { templateFormatSchema } from "../src/templates/template-format";

const pageSchema = z.object({
  text: z.string().min(1),
  scan: z.boolean().optional(),
});
const goldenSchema = z.array(z.object({
  id: z.string().min(1),
  template: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  document: z.string().min(1).optional(),
  pages: z.array(pageSchema).min(1).optional(),
  expected: z.unknown(),
}).refine((item) => item.document !== undefined || item.pages !== undefined));
type GoldenCase = z.infer<typeof goldenSchema>[number];

function templateKey(id: string, explicitKey?: string) {
  if (explicitKey) return explicitKey;
  if (id.startsWith("invoice-")) return "invoice";
  if (id.startsWith("receipt-")) return "receipt";
  if (id.startsWith("generic-")) return "generic-table";
  throw new Error(`Golden case ${id} does not identify a supported template.`);
}

function xmlEscape(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&apos;",
  })[character] ?? character);
}

function linesFor(text: string, maxLength = 42) {
  return text.split(/\r?\n/).flatMap((line) => {
    const words = line.split(/\s+/);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      if (current && `${current} ${word}`.length > maxLength) {
        lines.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) lines.push(current);
    return lines;
  });
}

async function scannedPagePng(text: string) {
  const lines = linesFor(text);
  const svgText = lines.map((line, index) =>
    `<text x="100" y="${180 + index * 75}">${xmlEscape(line)}</text>`,
  ).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2200">
    <rect width="100%" height="100%" fill="white"/>
    <g fill="#111" font-family="sans-serif" font-size="48">${svgText}</g>
  </svg>`;
  return sharp(Buffer.from(svg))
    .rotate(4, { background: { r: 255, g: 255, b: 255, alpha: 1 } })
    .png()
    .toBuffer();
}

async function makePdf(pages: Array<{ text: string; scan?: boolean }>) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const pageData of pages) {
    const page = pdf.addPage([612, 792]);
    if (pageData.scan) {
      const image = await pdf.embedPng(await scannedPagePng(pageData.text));
      page.drawImage(image, { x: 0, y: 0, width: 612, height: 792 });
      continue;
    }
    let y = 740;
    for (const line of linesFor(pageData.text, 86)) {
      page.drawText(line, { x: 40, y, size: 12, font, color: rgb(0.08, 0.08, 0.08) });
      y -= 18;
    }
  }
  return Buffer.from(await pdf.save());
}

async function documentInput(testCase: GoldenCase) {
  if (testCase.pages) {
    return { bytes: await makePdf(testCase.pages), contentType: "application/pdf" };
  }
  if (!testCase.document) throw new Error(`Golden case ${testCase.id} has no document content.`);
  return { bytes: Buffer.from(testCase.document, "utf8"), contentType: "text/csv" };
}

async function loadTemplate(key: string): Promise<ExtractionTemplate> {
  const source = JSON.parse(await readFile(join(process.cwd(), "templates", key, "template.json"), "utf8")) as unknown;
  const parsed = templateFormatSchema.parse(source);
  return {
    id: `eval-${parsed.key}-v${parsed.version}`,
    key: parsed.key,
    version: parsed.version,
    jsonSchema: parsed.schema,
    rules: parsed.validationRules,
  };
}

function formatMetric(name: string, value: number) {
  return `${name}: ${(value * 100).toFixed(2)}%`;
}

function estimatedCost(inputTokens: number, outputTokens: number) {
  const inputRate = Number(process.env.CLAUDE_INPUT_USD_PER_MILLION ?? "3");
  const outputRate = Number(process.env.CLAUDE_OUTPUT_USD_PER_MILLION ?? "15");
  if (![inputRate, outputRate].every((rate) => Number.isFinite(rate) && rate >= 0)) {
    throw new Error("Claude token price overrides must be non-negative numbers.");
  }
  return (inputTokens * inputRate + outputTokens * outputRate) / 1_000_000;
}

async function main() {
  if (!process.env.CLAUDE_API_KEY) {
    throw new Error("Set CLAUDE_API_KEY to run live evaluation; no provider request was made.");
  }
  const cases = goldenSchema.parse(JSON.parse(
    await readFile(join(process.cwd(), "eval", "benchmark.json"), "utf8"),
  ) as unknown);
  if (cases.length < 30) throw new Error(`Expected at least 30 golden documents, found ${cases.length}.`);

  const provider = new ClaudeExtractionProvider();
  const predictions: Array<{
    id: string;
    template: string;
    templateVersion: number;
    result: unknown;
    issues: unknown[];
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  }> = [];
  for (const testCase of cases) {
    const key = templateKey(testCase.id, testCase.template);
    const template = await loadTemplate(key);
    const result = await executeExtraction(await documentInput(testCase), template, provider);
    predictions.push({
      id: testCase.id,
      template: key,
      templateVersion: template.version,
      result: result.data,
      issues: result.issues,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      estimatedCostUsd: estimatedCost(result.inputTokens, result.outputTokens),
    });
    console.log(`${testCase.id}: ${result.issues.length} validation issue(s)`);
  }

  const resultRows = predictions.map(({ id, result }) => ({ id, result }));
  const byTemplate = [...new Set(predictions.map((item) => item.template))].map((template) => {
    const selected = cases.filter((item) => templateKey(item.id, item.template) === template);
    const templatePredictions = predictions.filter((item) => item.template === template);
    const templateVersion = templatePredictions[0]?.templateVersion;
    if (templateVersion === undefined
      || templatePredictions.some((item) => item.templateVersion !== templateVersion)) {
      throw new Error(`Live evaluation has inconsistent template versions for ${template}.`);
    }
    const inputTokens = templatePredictions.reduce((total, item) => total + item.inputTokens, 0);
    const outputTokens = templatePredictions.reduce((total, item) => total + item.outputTokens, 0);
    return {
      template,
      templateVersion,
      documents: selected.length,
      inputTokens,
      outputTokens,
      estimatedCostUsd: templatePredictions.reduce((total, item) => total + item.estimatedCostUsd, 0),
      ...scoreEvaluation(
        selected.map((item) => ({ id: item.id, document: item.document ?? "", expected: item.expected })),
        resultRows.filter((item) => selected.some((testCase) => testCase.id === item.id)),
      ),
    };
  });
  const overall = scoreEvaluation(
    cases.map((item) => ({ id: item.id, document: item.document ?? "", expected: item.expected })),
    resultRows,
  );
  const report = {
    evaluatedAt: new Date().toISOString(),
    model: provider.model,
    source: "live Claude provider; synthetic golden documents",
    estimatedPricing: {
      inputUsdPerMillionTokens: Number(process.env.CLAUDE_INPUT_USD_PER_MILLION ?? "3"),
      outputUsdPerMillionTokens: Number(process.env.CLAUDE_OUTPUT_USD_PER_MILLION ?? "15"),
      note: "Estimate based on configured rates; set CLAUDE_INPUT_USD_PER_MILLION and CLAUDE_OUTPUT_USD_PER_MILLION to override.",
    },
    overall,
    byTemplate,
    predictions,
  };
  const date = report.evaluatedAt.slice(0, 10);
  const outputPath = join(process.cwd(), "eval", "results", `${date}.json`);
  await mkdir(join(process.cwd(), "eval", "results"), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`);

  const baseline = liveBaselineSchema.parse(JSON.parse(
    await readFile(join(process.cwd(), "eval", "live-baseline.json"), "utf8"),
  ) as unknown);
  const baselineComparison = compareLiveBaseline(byTemplate, baseline);
  const summaryRows = byTemplate.map((item) =>
    `| ${item.template} | ${item.documents} | ${(item.precision * 100).toFixed(2)}% | ${(item.recall * 100).toFixed(2)}% | ${(item.f1 * 100).toFixed(2)}% | ${item.inputTokens.toLocaleString()} | ${item.outputTokens.toLocaleString()} | $${item.estimatedCostUsd.toFixed(4)} |`,
  );
  const summary = [
    `## Live extraction evaluation (${date})`,
    "",
    `Model: \`${provider.model}\``,
    "",
    "| Template | Docs | Precision | Recall | F1 | Input tokens | Output tokens | Est. cost (USD) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...summaryRows,
    "",
    `Accepted live baseline: ${baseline.acceptedAt ? `\`${baseline.acceptedAt}\`` : "not yet established"}.`,
    baselineComparison.unbaselined.length
      ? `No accepted baseline for: ${baselineComparison.unbaselined.join(", ")}.`
      : "All evaluated templates have accepted baselines.",
    baselineComparison.regressions.length
      ? `Accuracy regression greater than 2 points: ${baselineComparison.regressions.map((item) =>
        `${item.template} (${(item.accepted * 100).toFixed(2)}% → ${(item.current * 100).toFixed(2)}%)`,
      ).join(", ")}.`
      : "No template exceeded the allowed 2-point F1 drop.",
    "",
    `Full per-document output: \`${outputPath}\`.`,
    "",
  ].join("\n");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  console.log([
    `Model: ${provider.model}`,
    `Overall ${formatMetric("precision", overall.precision)}, ${formatMetric("recall", overall.recall)}, ${formatMetric("F1", overall.f1)}`,
    ...byTemplate.map((item) =>
      `${item.template} (${item.documents} docs): ${formatMetric("precision", item.precision)}, ${formatMetric("recall", item.recall)}, ${formatMetric("F1", item.f1)}, ${item.inputTokens} input / ${item.outputTokens} output tokens, $${item.estimatedCostUsd.toFixed(4)} estimated`,
    ),
    baselineComparison.unbaselined.length
      ? `No accepted live baseline for: ${baselineComparison.unbaselined.join(", ")}.`
      : "All templates have an accepted live baseline.",
    `Saved live evaluation report: ${outputPath}`,
  ].join("\n"));
  if (baselineComparison.regressions.length) {
    throw new Error(`More than 2 F1 points of regression: ${baselineComparison.regressions.map(({ template }) => template).join(", ")}.`);
  }
}

void main().catch((error: unknown) => {
  console.error("Live extraction evaluation failed.", error);
  process.exitCode = 1;
});
