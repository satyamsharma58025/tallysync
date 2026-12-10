import { ConnectorError } from "./errors";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPath(value: unknown, path: string): { found: boolean; value?: unknown } {
  let current = value;
  for (const segment of path.split(".")) {
    if (!isRecord(current) && !Array.isArray(current)) return { found: false };
    if (!Object.hasOwn(current, segment)) return { found: false };
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function resolveTemplateValue(value: unknown, payload: unknown): unknown {
  if (Array.isArray(value)) return value.map((child) => resolveTemplateValue(child, payload));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [
      key,
      resolveTemplateValue(child, payload),
    ]));
  }
  if (typeof value !== "string") return value;
  const fullMatch = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/.exec(value);
  if (fullMatch) {
    const resolved = getPath(payload, fullMatch[1]);
    if (!resolved.found) {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `Template source ${fullMatch[1]} is missing.`, false);
    }
    return resolved.value;
  }
  const interpolated = value.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_token, path: string) => {
    const resolved = getPath(payload, path);
    if (!resolved.found) {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `Template source ${path} is missing.`, false);
    }
    if (resolved.value !== null && typeof resolved.value === "object") {
      throw new ConnectorError("TYPE_MISMATCH", `Template source ${path} must be a scalar value.`, false);
    }
    return resolved.value === null ? "" : String(resolved.value);
  });
  if (/\{\{|\}\}/.test(interpolated)) {
    throw new ConnectorError("INVALID_MAPPING", "The template contains an invalid placeholder.", false);
  }
  return interpolated;
}

export function renderJsonTemplate(template: string, payload: unknown) {
  let parsedTemplate: unknown;
  try {
    parsedTemplate = JSON.parse(template);
  } catch {
    throw new ConnectorError("INVALID_MAPPING", "The body template must be valid JSON.", false);
  }
  const body = JSON.stringify(resolveTemplateValue(parsedTemplate, payload));
  if (body === undefined) {
    throw new ConnectorError("INVALID_MAPPING", "The body template did not produce JSON data.", false);
  }
  return body;
}

export function renderTextTemplate(template: string, payload: unknown) {
  const result = template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_token, path: string) => {
    const resolved = getPath(payload, path);
    if (!resolved.found) {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `Template source ${path} is missing.`, false);
    }
    if (resolved.value === null) return "";
    if (typeof resolved.value === "object") {
      return JSON.stringify(resolved.value) ?? "";
    }
    return String(resolved.value);
  });
  if (/\{\{|\}\}/.test(result)) {
    throw new ConnectorError("INVALID_MAPPING", "The template contains an invalid placeholder.", false);
  }
  return result;
}
