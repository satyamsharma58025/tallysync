import type {
  ExtractedField,
  ExtractionTemplate,
  FieldEvidence,
  LayoutEvidence,
  ValidationIssue,
} from "./types";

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

  if (schema.type === "array" && Array.isArray(value) && schema.items) {
    value.forEach((item, index) => {
      issues.push(...requiredFieldIssues(item, schema.items, `${parentPath}[${index}]`));
    });
  }

  return issues;
}

function plausibleDateIssues(value: unknown, path = ""): ValidationIssue[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => plausibleDateIssues(item, `${path}[${index}]`));
  }
  if (!isRecord(value)) {
    if (!/date/i.test(path) || typeof value !== "string" || !value) return [];
    const timestamp = Date.parse(value);
    if (!Number.isFinite(timestamp)) {
      return [{ path, severity: "error", message: "Date value is not parseable." }];
    }
    const year = new Date(timestamp).getUTCFullYear();
    const currentYear = new Date().getUTCFullYear();
    if (year < 1900 || year > currentYear + 5) {
      return [{ path, severity: "warning", message: "Date is outside the expected plausible range." }];
    }
    return [];
  }

  return Object.entries(value).flatMap(([key, child]) =>
    plausibleDateIssues(child, path ? `${path}.${key}` : key),
  );
}

function lineSumIssues(value: unknown, path = ""): ValidationIssue[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => lineSumIssues(item, `${path}[${index}]`));
  }
  if (!isRecord(value)) return [];

  const issues: ValidationIssue[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (
      Array.isArray(child)
      && child.length > 0
      && child.every((item) =>
        isRecord(item)
        && typeof item.quantity === "number"
        && typeof item.unit_price === "number",
      )
    ) {
      const expectedTotal = value.subtotal ?? value.total;
      if (typeof expectedTotal === "number") {
        const sum = child.reduce((total, item) => {
          if (!isRecord(item) || typeof item.quantity !== "number" || typeof item.unit_price !== "number") {
            return total;
          }
          return total + item.quantity * item.unit_price;
        }, 0);
        if (Math.round(sum * 100) !== Math.round(expectedTotal * 100)) {
          const totalPath = value.subtotal !== undefined
            ? (path ? `${path}.subtotal` : "subtotal")
            : (path ? `${path}.total` : "total");
          issues.push({
            path: totalPath,
            severity: "warning",
            message: `Line items sum to ${sum.toFixed(2)}, not ${expectedTotal.toFixed(2)}.`,
          });
        }
      }
    }
    if (isRecord(child) || Array.isArray(child)) {
      issues.push(...lineSumIssues(child, path ? `${path}.${key}` : key));
    }
  }
  return issues;
}

export function runSelfChecks(data: unknown, template: ExtractionTemplate): ValidationIssue[] {
  return [
    ...requiredFieldIssues(data, template.jsonSchema),
    ...plausibleDateIssues(data),
    ...lineSumIssues(data),
  ];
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
