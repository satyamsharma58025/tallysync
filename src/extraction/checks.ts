import type {
  ExtractedField,
  ExtractionTemplate,
  FieldEvidence,
  LayoutEvidence,
  ValidationIssue,
} from "./types";
import { validateExtractionRules } from "./validation";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmpty(value: unknown) {
  return value === undefined || value === null || value === "";
}

function requiredFieldIssues(
  value: unknown,
  schema: unknown,
  parentPath = "",
): ValidationIssue[] {
  if (!isRecord(schema)) return [];
  const issues: ValidationIssue[] = [];

  if (schema.type === "object" && isRecord(schema.properties)) {
    const objectValue = isRecord(value) ? value : {};
    const required = Array.isArray(schema.required)
      ? schema.required.filter((field): field is string => typeof field === "string")
      : [];
    for (const field of required) {
      const path = parentPath ? `${parentPath}.${field}` : field;
      if (isEmpty(objectValue[field])) {
        issues.push({
          path,
          severity: "error",
          message: "Required value is missing.",
        });
      }
    }

    for (const [field, childSchema] of Object.entries(schema.properties)) {
      if (field in objectValue) {
        const path = parentPath ? `${parentPath}.${field}` : field;
        issues.push(...requiredFieldIssues(objectValue[field], childSchema, path));
      }
    }
  }

  if (schema.type === "array" && Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push({
        path: parentPath,
        severity: "error",
        message: `At least ${schema.minItems} row(s) are required.`,
      });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      issues.push({
        path: parentPath,
        severity: "error",
        message: `No more than ${schema.maxItems} row(s) are allowed.`,
      });
    }
    if (schema.items) {
      value.forEach((item, index) => {
        issues.push(...requiredFieldIssues(item, schema.items, `${parentPath}[${index}]`));
      });
    }
  }

  return issues;
}

export function runSelfChecks(data: unknown, template: ExtractionTemplate): ValidationIssue[] {
  const ruleIssues = validateExtractionRules(data, template.rules);
  const configuredRequiredPaths = new Set(
    Array.isArray(template.rules)
      ? template.rules.flatMap((rule) =>
        isRecord(rule) && rule.type === "required" && typeof rule.path === "string"
          ? [rule.path]
          : [],
      )
      : [],
  );
  const schemaIssues = requiredFieldIssues(data, template.jsonSchema)
    .filter((issue) => !(
      configuredRequiredPaths.has(issue.path)
      && issue.message === "Required value is missing."
    ));
  return [...ruleIssues, ...schemaIssues];
}

function normalizePath(path: string) {
  return path.replace(/^\$\.?/, "");
}

function isValidBbox(value: unknown): value is [number, number, number, number] {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item))) {
    return false;
  }
  const [x0, y0, x1, y1] = value;
  return x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1 && x0 <= x1 && y0 <= y1;
}

function flattenValues(value: unknown, path = ""): Array<{ path: string; value: unknown }> {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => flattenValues(item, `${path}[${index}]`));
  }
  if (isRecord(value)) {
    return Object.entries(value).flatMap(([key, child]) =>
      flattenValues(child, path ? `${path}.${key}` : key),
    );
  }
  return [{ path: path || "value", value }];
}

function evidenceFor(
  evidence: FieldEvidence[],
  layout: LayoutEvidence[],
  pageCount: number,
): Map<string, ExtractedField> {
  const byPath = new Map<string, ExtractedField>();
  for (const item of evidence) {
    const path = normalizePath(item.path);
    const sourceText = item.sourceText.trim();
    const normalizedSource = sourceText.toLocaleLowerCase().replace(/\s+/g, " ");
    const matchingLayout = normalizedSource
      ? layout.find((candidate) =>
        candidate.text.toLocaleLowerCase().replace(/\s+/g, " ").includes(normalizedSource),
      )
      : undefined;
    const page = matchingLayout?.page
      ?? (Number.isInteger(item.page) && item.page >= 1 && item.page <= pageCount ? item.page : null);
    const bbox = matchingLayout?.bbox ?? (isValidBbox(item.bbox) ? item.bbox : null);
    byPath.set(path, {
      path,
      value: undefined,
      confidence: Math.max(0, Math.min(1, Number.isFinite(item.confidence) ? item.confidence : 0)),
      page,
      bbox,
      sourceText: sourceText || null,
    });
  }
  return byPath;
}

export function buildExtractedFields(
  data: unknown,
  evidence: FieldEvidence[],
  layout: LayoutEvidence[],
  pageCount: number,
  issues: ValidationIssue[],
): ExtractedField[] {
  const evidenceByPath = evidenceFor(evidence, layout, pageCount);
  const issuePaths = new Set(issues.filter((issue) => issue.severity === "error").map((issue) => issue.path));

  return flattenValues(data).map(({ path, value }) => {
    const located = evidenceByPath.get(path);
    let confidence = located?.confidence ?? 0.2;
    if (!located?.page || !located.bbox || !located.sourceText) confidence = Math.min(confidence, 0.2);
    if (issuePaths.has(path)) confidence = Math.min(confidence, 0.3);
    return {
      path,
      value,
      confidence,
      page: located?.page ?? null,
      bbox: located?.bbox ?? null,
      sourceText: located?.sourceText ?? null,
    };
  });
}
