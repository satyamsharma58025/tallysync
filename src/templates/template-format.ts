import { z } from "zod";

export const templateFunctionGroups = [
  "finance",
  "logistics",
  "hr",
  "legal",
  "insurance",
  "healthcare",
  "real-estate",
  "education",
  "public-sector",
  "general",
] as const;

export const templateFormatSchema = z.object({
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  version: z.number().int().positive(),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(1_000),
  functionGroup: z.enum(templateFunctionGroups),
  languages: z.array(z.string().regex(/^[a-z]{2}(?:-[A-Z]{2})?$/)).min(1),
  schema: z.record(z.string(), z.unknown()),
  fieldHints: z.record(z.string(), z.string().max(500)),
  validationRules: z.array(z.unknown()),
  suggestedConnectors: z.array(z.string().regex(/^[a-z][a-z0-9-]*$/)),
  mappingPresets: z.array(z.object({
    connectorId: z.string().regex(/^[a-z][a-z0-9-]*$/),
    rules: z.array(z.unknown()),
  }).strict()),
  sampleFile: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/),
  expectedOutput: z.record(z.string(), z.unknown()),
  accuracyBadge: z.object({
    status: z.enum(["verified", "beta"]),
    fieldF1: z.number().min(0).max(1).nullable(),
    source: z.enum(["snapshot", "live"]),
  }).strict(),
}).strict();

export type TemplateAsset = z.infer<typeof templateFormatSchema>;
