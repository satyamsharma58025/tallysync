export interface TemplateVersionChange {
  type: "added" | "removed" | "renamed" | "type_changed" | "required_changed" | "rules_changed";
  path: string;
  previousPath?: string;
  details: string;
  breaking: boolean;
}

type JsonSchema = Record<string, unknown>;

function isRecord(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface SchemaField {
  type: string;
  description: string;
  required: boolean;
}

function schemaFields(schema: unknown): Map<string, SchemaField> {
  const fields = new Map<string, SchemaField>();
  function visit(value: unknown, path: string, required: boolean) {
    if (!isRecord(value)) return;
    if (path) {
      fields.set(path, {
        type: Array.isArray(value.type) ? value.type.join("|")
          : typeof value.type === "string" ? value.type : "unknown",
        description: typeof value.description === "string" ? value.description.trim() : "",
        required,
      });
    }
    const requiredPaths = new Set(
      Array.isArray(value.required)
        ? value.required.filter((item): item is string => typeof item === "string")
        : [],
    );
    if (isRecord(value.properties)) {
      for (const [key, child] of Object.entries(value.properties)) {
        visit(child, path ? `${path}.${key}` : key, requiredPaths.has(key));
      }
    }
    if (isRecord(value.items)) {
      visit(value.items, `${path}[]`, true);
    }
  }
  visit(schema, "", false);
  return fields;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(value[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function diffTemplateVersions(
  previousSchema: unknown,
  previousRules: unknown,
  nextSchema: unknown,
  nextRules: unknown,
): { changes: TemplateVersionChange[]; breaking: boolean } {
  const previous = schemaFields(previousSchema);
  const next = schemaFields(nextSchema);
  const removed = [...previous].filter(([path]) => !next.has(path));
  const added = [...next].filter(([path]) => !previous.has(path));
  const changes: TemplateVersionChange[] = [];

  const unmatchedAdded = new Set(added.map(([path]) => path));
  for (const [oldPath, oldField] of removed) {
    const rename = added.find(([newPath, newField]) =>
      unmatchedAdded.has(newPath)
      && oldField.type === newField.type
      && oldField.description.length > 0
      && oldField.description === newField.description,
    );
    if (rename) {
      unmatchedAdded.delete(rename[0]);
      changes.push({
        type: "renamed",
        path: rename[0],
        previousPath: oldPath,
        details: `${oldPath} was renamed to ${rename[0]}.`,
        breaking: true,
      });
    } else {
      changes.push({
        type: "removed",
        path: oldPath,
        details: `${oldPath} was removed.`,
        breaking: true,
      });
    }
  }
  for (const [path, field] of added) {
    if (!unmatchedAdded.has(path)) continue;
    changes.push({
      type: "added",
      path,
      details: `${path} was added (${field.type}${field.required ? ", required" : ""}).`,
      breaking: field.required,
    });
  }
  for (const [path, oldField] of previous) {
    const newField = next.get(path);
    if (!newField) continue;
    if (oldField.type !== newField.type) {
      changes.push({
        type: "type_changed",
        path,
        details: `${path} changed from ${oldField.type} to ${newField.type}.`,
        breaking: true,
      });
    }
    if (oldField.required !== newField.required) {
      changes.push({
        type: "required_changed",
        path,
        details: `${path} is now ${newField.required ? "required" : "optional"}.`,
        breaking: newField.required,
      });
    }
  }
  if (stableJson(previousRules) !== stableJson(nextRules)) {
    changes.push({
      type: "rules_changed",
      path: "validationRules",
      details: "Validation rules changed.",
      breaking: true,
    });
  }
  return { changes, breaking: changes.some((change) => change.breaking) };
}
