export type CorrectionValue = string | number | boolean | null;

export interface ReviewableField {
  id: string;
  path: string;
  value: unknown;
}

export interface ReviewCorrectionChange {
  path: string;
  from: unknown;
  to: CorrectionValue;
}

export type ReviewCorrectionResult =
  | { ok: true; changes: ReviewCorrectionChange[] }
  | { ok: false; error: string };

function isScalar(value: unknown): value is CorrectionValue {
  return value === null
    || typeof value === "string"
    || typeof value === "boolean"
    || (typeof value === "number" && Number.isFinite(value));
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function buildReviewChanges(
  fields: ReviewableField[],
  corrections: Record<string, unknown>,
): ReviewCorrectionResult {
  const byPath = new Map(fields.map((field) => [field.path, field]));
  const changes: ReviewCorrectionChange[] = [];
  for (const [path, value] of Object.entries(corrections)) {
    const field = byPath.get(path);
    if (!field || !isScalar(value)) {
      return { ok: false, error: `Correction for ${path} is invalid.` };
    }
    const validType = field.value === null
      || (typeof field.value !== "object" && typeof field.value === typeof value);
    if (!validType) {
      return { ok: false, error: `Correction for ${path} has the wrong value type.` };
    }
    if (!sameValue(field.value, value)) changes.push({ path, from: field.value, to: value });
  }
  return { ok: true, changes };
}
