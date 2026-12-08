export interface StoredFieldValue {
  path: string;
  value: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pathParts(path: string): Array<string | number> {
  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[(?:0|[1-9]\d*)\])*$/.test(path)) {
    throw new Error(`Invalid extracted-field path: ${path}.`);
  }
  const tokens = path.match(/[^.[\]]+|\[\d+\]/g);
  if (!tokens?.length) throw new Error(`Invalid extracted-field path: ${path}.`);
  return tokens.map((token) => {
    if (!token.startsWith("[")) {
      if (token === "__proto__" || token === "constructor" || token === "prototype") {
        throw new Error(`Unsafe extracted-field path: ${path}.`);
      }
      return token;
    }
    const index = Number(token.slice(1, -1));
    if (!Number.isSafeInteger(index) || index > 10_000) {
      throw new Error(`Extracted-field array index is out of range: ${path}.`);
    }
    return index;
  });
}

export function restoreExtractedData(fields: StoredFieldValue[]): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = pathParts(field.path);
    let current: Record<string, unknown> | unknown[] = root;
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part === undefined) throw new Error(`Invalid extracted-field path: ${field.path}.`);
      const last = index === parts.length - 1;
      if (last) {
        if (Array.isArray(current) && typeof part === "number") {
          if (current[part] !== undefined) throw new Error(`Duplicate extracted-field path: ${field.path}.`);
          current[part] = field.value;
        } else if (!Array.isArray(current) && typeof part === "string") {
          if (Object.hasOwn(current, part)) throw new Error(`Duplicate extracted-field path: ${field.path}.`);
          current[part] = field.value;
        } else throw new Error(`Inconsistent extracted-field path: ${field.path}.`);
        continue;
      }

      const nextPart = parts[index + 1];
      if (nextPart === undefined) throw new Error(`Invalid extracted-field path: ${field.path}.`);
      if (Array.isArray(current)) {
        if (typeof part !== "number") throw new Error(`Inconsistent extracted-field path: ${field.path}.`);
        if (!Object.hasOwn(current, part)) current[part] = typeof nextPart === "number" ? [] : {};
        const child: unknown = current[part];
        if (Array.isArray(child) || isRecord(child)) current = child;
        else throw new Error(`Conflicting extracted-field paths at ${field.path}.`);
      } else {
        if (typeof part !== "string") throw new Error(`Inconsistent extracted-field path: ${field.path}.`);
        if (!Object.hasOwn(current, part)) current[part] = typeof nextPart === "number" ? [] : {};
        const child: unknown = current[part];
        if (Array.isArray(child) || isRecord(child)) current = child;
        else throw new Error(`Conflicting extracted-field paths at ${field.path}.`);
      }
    }
  }
  return root;
}
