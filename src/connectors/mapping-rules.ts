import { z } from "zod";

const sourcePathSchema = z.string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[A-Za-z_$][\w$]*(?:\[\])?(?:\.(?:[A-Za-z_$][\w$]*(?:\[\])?))*$/)
  .refine((path) => !path.replaceAll("[]", "").split(".").some((part) =>
    part === "__proto__" || part === "constructor" || part === "prototype",
  ));
const destinationPathSchema = z.string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/)
  .refine((path) => !path.split(".").some((part) =>
    part === "__proto__" || part === "constructor" || part === "prototype",
  ));
const jsonValueSchema = z.json();
const localPathSchema = z.string()
  .min(1)
  .max(500)
  .regex(/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/)
  .refine((path) => !path.split(".").some((part) =>
    part === "__proto__" || part === "constructor" || part === "prototype",
  ));
const regexPatternSchema = z.string().min(1).max(200).refine(isSafeRegexPattern);

export function isSafeRegexPattern(pattern: string) {
  if (
    /\\[1-9]|\(\?[=!<]/.test(pattern)
    || /\([^)]*(?:[+*]|\{\d+(?:,\d*)?\})[^)]*\)(?:[+*]|\{\d+(?:,\d*)?\})/.test(pattern)
    || /\([^)]*\|[^)]*\)(?:[+*]|\{\d+(?:,\d*)?\})/.test(pattern)
  ) return false;
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

export const mappingTransformSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("identity") }).strict(),
  z.object({ type: z.literal("constant"), value: jsonValueSchema }).strict(),
  z.object({
    type: z.literal("rename"),
    from: z.string().regex(/^[A-Za-z_$][\w$]*$/)
      .refine((key) => key !== "__proto__" && key !== "constructor" && key !== "prototype"),
    to: z.string().regex(/^[A-Za-z_$][\w$]*$/)
      .refine((key) => key !== "__proto__" && key !== "constructor" && key !== "prototype"),
  }).strict(),
  z.object({
    type: z.literal("formatDate"),
    format: z.enum(["iso-date", "iso-datetime", "us-date", "eu-date"]),
  }).strict(),
  z.object({
    type: z.literal("numberFormat"),
    decimals: z.number().int().min(0).max(12).default(2),
    grouping: z.boolean().default(false),
  }).strict(),
  z.object({
    type: z.literal("round"),
    decimals: z.number().int().min(0).max(12).default(0),
    mode: z.enum(["round", "floor", "ceil", "truncate"]).default("round"),
  }).strict(),
  z.object({ type: z.literal("uppercase") }).strict(),
  z.object({ type: z.literal("lowercase") }).strict(),
  z.object({ type: z.literal("trim") }).strict(),
  z.object({
    type: z.literal("concat"),
    sourcePaths: z.array(sourcePathSchema).min(1).max(50),
    separator: z.string().max(100).default(""),
  }).strict(),
  z.object({
    type: z.literal("split"),
    separator: z.string().min(1).max(100),
  }).strict(),
  z.object({
    type: z.literal("regexExtract"),
    pattern: regexPatternSchema,
    group: z.number().int().min(0).max(20).default(0),
  }).strict(),
  z.object({
    type: z.literal("lookup"),
    tableId: z.uuid(),
    defaultValue: jsonValueSchema.optional(),
  }).strict(),
  z.object({
    type: z.literal("conditional"),
    operator: z.enum(["equals", "notEquals", "gt", "gte", "lt", "lte", "contains", "empty", "notEmpty"]),
    compareValue: jsonValueSchema.optional(),
    thenValue: jsonValueSchema,
    elseValue: jsonValueSchema,
  }).strict(),
  z.object({
    type: z.literal("currencyConvert"),
    rate: z.number().positive().finite().optional(),
    datePath: sourcePathSchema.optional(),
    rates: z.array(z.object({
      effectiveDate: z.iso.date(),
      rate: z.number().positive().finite(),
    }).strict()).min(1).max(5_000).optional(),
    decimals: z.number().int().min(0).max(12).default(2),
  }).strict().superRefine((transform, context) => {
    if (transform.rate !== undefined && transform.rates?.length) {
      context.addIssue({ code: "custom", path: ["rate"], message: "Use either a fixed rate or dated rates, not both." });
    }
    if (transform.rate === undefined && !transform.rates?.length) {
      context.addIssue({ code: "custom", path: ["rate"], message: "A fixed rate or dated rates are required." });
    }
    if (transform.rates?.length && !transform.datePath) {
      context.addIssue({ code: "custom", path: ["datePath"], message: "A date path is required for dated rates." });
    }
    const dates = new Set<string>();
    for (const [index, item] of (transform.rates ?? []).entries()) {
      if (dates.has(item.effectiveDate)) {
        context.addIssue({
          code: "custom",
          path: ["rates", index, "effectiveDate"],
          message: "Effective dates must be unique.",
        });
      }
      dates.add(item.effectiveDate);
    }
  }),
  z.object({
    type: z.literal("sumLineItems"),
    valuePath: localPathSchema.optional(),
  }).strict(),
  z.object({ type: z.literal("countLineItems") }).strict(),
  z.object({
    type: z.literal("defaultIfEmpty"),
    value: jsonValueSchema,
  }).strict(),
  z.object({
    type: z.literal("expression"),
    expression: z.string().min(1).max(512),
  }).strict(),
]);

export const mappingRuleSchema = z.object({
  sourcePath: sourcePathSchema.optional(),
  destinationPath: destinationPathSchema,
  transform: mappingTransformSchema.default({ type: "identity" }),
}).strict().superRefine((rule, context) => {
  const sourceOptional = ["constant", "concat", "expression"].includes(rule.transform.type);
  if (!rule.sourcePath && !sourceOptional) {
    context.addIssue({
      code: "custom",
      path: ["sourcePath"],
      message: "This transform requires a source field.",
    });
  }
});

export const mappingRulesSchema = z.array(mappingRuleSchema).max(500)
  .superRefine((rules, context) => {
    const destinations = new Set<string>();
    for (const [index, rule] of rules.entries()) {
      if (destinations.has(rule.destinationPath)) {
        context.addIssue({
          code: "custom",
          path: [index, "destinationPath"],
          message: "Each destination field can only be mapped once.",
        });
      }
      destinations.add(rule.destinationPath);
    }
  });

export type MappingRule = z.infer<typeof mappingRuleSchema>;
export type MappingTransform = z.infer<typeof mappingTransformSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function schemaFieldPaths(value: unknown, prefix = ""): string[] {
  if (!isRecord(value)) return prefix ? [prefix] : [];
  if (isRecord(value.properties)) {
    return [
      ...(prefix ? [prefix] : []),
      ...Object.entries(value.properties).flatMap(([key, child]) =>
        schemaFieldPaths(child, prefix ? `${prefix}.${key}` : key),
      ),
    ];
  }
  if (value.type === "array" && isRecord(value.items)) {
    return [
      ...(prefix ? [prefix] : []),
      ...schemaFieldPaths(value.items, `${prefix}[]`),
    ];
  }
  return prefix ? [prefix] : [];
}
