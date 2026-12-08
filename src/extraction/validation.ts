import { z } from "zod";
import type { ValidationIssue } from "./types";

const severitySchema = z.enum(["error", "warning"]);
const requiredRule = z.object({
  type: z.literal("required"),
  path: z.string().min(1),
  severity: severitySchema,
  message: z.string().min(1),
});
const regexRule = z.object({
  type: z.literal("regex"),
  path: z.string().min(1),
  pattern: z.string(),
  severity: severitySchema,
  message: z.string().min(1),
});
const dateRangeRule = z.object({
  type: z.literal("date_range"),
  path: z.string().min(1),
  min: z.string().optional(),
  max: z.string().optional(),
  severity: severitySchema,
  message: z.string().min(1),
}).refine((rule) => rule.min !== undefined || rule.max !== undefined, {
  message: "A date range rule must define a minimum or maximum.",
});
const itemSumRule = z.object({
  type: z.literal("sum"),
  items_path: z.string().min(1),
  value_path: z.string().min(1).optional(),
  quantity_path: z.string().min(1).optional(),
  unit_price_path: z.string().min(1).optional(),
  total_path: z.string().min(1),
  tolerance: z.number().nonnegative().default(0),
  severity: severitySchema,
  message: z.string().min(1),
}).refine((rule) =>
  rule.value_path !== undefined
  || (rule.quantity_path !== undefined && rule.unit_price_path !== undefined), {
  message: "An item sum rule needs a value path or quantity and unit-price paths.",
});
const valueSumRule = z.object({
  type: z.literal("sum"),
  values: z.array(z.string().min(1)).min(1),
  total_path: z.string().min(1),
  tolerance: z.number().nonnegative().default(0),
  severity: severitySchema,
  message: z.string().min(1),
});
const ruleSchema = z.union([
  requiredRule,
  regexRule,
  dateRangeRule,
  itemSumRule,
  valueSumRule,
]);

type ValidationRule = z.infer<typeof ruleSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function valueAtPath(value: unknown, path: string): unknown {
  let current = value;
  for (const segment of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function ruleIssue(rule: ValidationRule, path: string): ValidationIssue {
  return { path, severity: rule.severity, message: rule.message };
}

function dateBound(value: string, now: Date) {
  const resolved = value === "today" ? now.toISOString().slice(0, 10) : value;
  const timestamp = Date.parse(resolved);
  if (!Number.isFinite(timestamp)) throw new Error(`Invalid date range bound: ${value}.`);
  return timestamp;
}

function evaluateRule(
  data: unknown,
  rule: ValidationRule,
  now: Date,
): ValidationIssue[] {
  if (rule.type === "required") {
    const value = valueAtPath(data, rule.path);
    return value === undefined || value === null || value === ""
      ? [ruleIssue(rule, rule.path)]
      : [];
  }

  if (rule.type === "regex") {
    const value = valueAtPath(data, rule.path);
    if (value === undefined || value === null || value === "") return [];
    const pattern = new RegExp(rule.pattern);
    return typeof value === "string" && pattern.test(value)
      ? []
      : [ruleIssue(rule, rule.path)];
  }

  if (rule.type === "date_range") {
    const value = valueAtPath(data, rule.path);
    if (value === undefined || value === null || value === "") return [];
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
      return [ruleIssue(rule, rule.path)];
    }
    const timestamp = Date.parse(value);
    const outsideMin = rule.min !== undefined && timestamp < dateBound(rule.min, now);
    const outsideMax = rule.max !== undefined && timestamp > dateBound(rule.max, now);
    return outsideMin || outsideMax ? [ruleIssue(rule, rule.path)] : [];
  }

  const total = valueAtPath(data, rule.total_path);
  if (typeof total !== "number" || !Number.isFinite(total)) return [];

  let sum: number;
  if ("values" in rule) {
    const values = rule.values.map((path) => valueAtPath(data, path));
    if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) return [];
    sum = values.reduce<number>(
      (totalValue, value) => totalValue + (typeof value === "number" ? value : 0),
      0,
    );
  } else {
    const items = valueAtPath(data, rule.items_path);
    if (!Array.isArray(items)) return [];
    const values = items.map((item) => {
      if (rule.value_path) return valueAtPath(item, rule.value_path);
      const quantity = rule.quantity_path ? valueAtPath(item, rule.quantity_path) : undefined;
      const unitPrice = rule.unit_price_path ? valueAtPath(item, rule.unit_price_path) : undefined;
      return typeof quantity === "number" && typeof unitPrice === "number"
        ? quantity * unitPrice
        : undefined;
    });
    if (values.some((value) => typeof value !== "number" || !Number.isFinite(value))) return [];
    sum = values.reduce<number>(
      (totalValue, value) => totalValue + (typeof value === "number" ? value : 0),
      0,
    );
  }

  return Math.abs(sum - total) <= rule.tolerance ? [] : [ruleIssue(rule, rule.total_path)];
}

export function validateExtractionRules(
  data: unknown,
  rules: unknown,
  now = new Date(),
): ValidationIssue[] {
  if (!Array.isArray(rules)) throw new Error("Template validation rules must be an array.");
  return rules.flatMap((rawRule, index) => {
    const parsed = ruleSchema.safeParse(rawRule);
    if (!parsed.success) {
      throw new Error(`Invalid template validation rule at index ${index}: ${parsed.error.message}`);
    }
    if (parsed.data.type === "regex") new RegExp(parsed.data.pattern);
    if (parsed.data.type === "date_range") {
      if (parsed.data.min !== undefined) dateBound(parsed.data.min, now);
      if (parsed.data.max !== undefined) dateBound(parsed.data.max, now);
    }
    return evaluateRule(data, parsed.data, now);
  });
}
