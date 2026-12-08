import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validateExtractionRules } from "../src/extraction/validation";

const assets = [
  { key: "invoice", ruleTypes: ["required", "regex", "date_range", "sum"] },
  { key: "receipt", ruleTypes: ["required", "regex", "date_range", "sum"] },
  { key: "generic-table", ruleTypes: ["required", "regex", "date_range", "sum"] },
] as const;
const assetSchema = z.object({
  key: z.string(),
  version: z.number().int().positive(),
  name: z.string(),
  schema: z.record(z.string(), z.unknown()),
  rules: z.array(z.object({
    type: z.enum(["required", "regex", "date_range", "sum"]),
    severity: z.enum(["error", "warning"]),
    message: z.string().min(1),
  }).passthrough()),
});

describe("versioned system extraction templates", () => {
  it.each(assets)("loads the $key schema, rules, and anonymized sample", async ({ key, ruleTypes }) => {
    const root = join(process.cwd(), "templates", key);
    const template = assetSchema.parse(JSON.parse(await readFile(join(root, "v1.json"), "utf8")) as unknown);
    const sample = JSON.parse(await readFile(join(root, "sample.json"), "utf8")) as unknown;
    const types = new Set(template.rules.map((rule) => rule.type));

    expect(template).toMatchObject({ key, version: 1 });
    expect(Object.keys(template.schema)).toContain("type");
    for (const ruleType of ruleTypes) expect(types.has(ruleType)).toBe(true);
    expect(sample).toBeTypeOf("object");
    expect(validateExtractionRules(sample, template.rules, new Date("2026-01-01T00:00:00.000Z"))).toEqual([]);
  });
});
