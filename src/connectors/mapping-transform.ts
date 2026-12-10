import { ConnectorError } from "./errors";
import { isSafeRegexPattern, mappingRulesSchema } from "./mapping-rules";
import type { MappingTransform } from "./mapping-rules";
import { restoreExtractedData } from "../extraction/field-values";
import type { ZodType } from "zod";

type ValueResult = { found: boolean; value?: unknown };
type LookupTables = Record<string, Record<string, unknown>>;

export function getMappingLookupTableIds(rulesValue: unknown) {
  const parsed = mappingRulesSchema.safeParse(rulesValue);
  if (!parsed.success) invalid("The saved mapping rules are invalid.");
  return [...new Set(parsed.data.flatMap((rule) =>
    rule.transform.type === "lookup" ? [rule.transform.tableId] : [],
  ))];
}

function invalid(message: string): never {
  throw new ConnectorError("INVALID_MAPPING", message, false);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeSegments(path: string) {
  const segments = path.split(".");
  if (segments.some((segment) =>
    !/^[A-Za-z_$][\w$]*$/.test(segment)
      || segment === "__proto__"
      || segment === "constructor"
      || segment === "prototype",
  )) {
    invalid(`Mapping path ${path} is invalid.`);
  }
  return segments;
}

function getPath(value: unknown, path: string): ValueResult {
  let currentValues: unknown[] = [value];
  let hasWildcard = false;
  for (const rawSegment of path.split(".")) {
    const wildcard = rawSegment.endsWith("[]");
    const segment = wildcard ? rawSegment.slice(0, -2) : rawSegment;
    if (!/^[A-Za-z_$][\w$]*$/.test(segment)
      || segment === "__proto__"
      || segment === "constructor"
      || segment === "prototype") {
      invalid(`Mapping source path ${path} is invalid.`);
    }

    const nextValues: unknown[] = [];
    for (const current of currentValues) {
      if (!isRecord(current) || !Object.hasOwn(current, segment)) continue;
      const child = current[segment];
      if (wildcard) {
        hasWildcard = true;
        if (Array.isArray(child)) nextValues.push(...child);
      } else {
        nextValues.push(child);
      }
    }
    currentValues = nextValues;
    if (!currentValues.length) return { found: false };
  }
  return {
    found: true,
    value: hasWildcard ? currentValues : currentValues.length === 1 ? currentValues[0] : currentValues,
  };
}

function isEmpty(value: unknown) {
  return value === undefined
    || value === null
    || value === ""
    || (Array.isArray(value) && value.length === 0)
    || (isRecord(value) && Object.keys(value).length === 0);
}

function scalarText(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  invalid("This transform only accepts scalar values.");
}

function finiteNumber(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid("This transform requires a finite number.");
  }
  return value;
}

function roundNumber(value: number, decimals: number, mode: "round" | "floor" | "ceil" | "truncate") {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  if (!Number.isFinite(scaled)) invalid("The rounded number is outside the supported range.");
  const rounded = mode === "floor"
    ? Math.floor(scaled)
    : mode === "ceil"
      ? Math.ceil(scaled)
      : mode === "truncate"
        ? Math.trunc(scaled)
        : Math.round(scaled);
  const result = rounded / factor;
  if (!Number.isFinite(result)) invalid("The rounded number is outside the supported range.");
  return result;
}

function dateValue(value: unknown) {
  if (typeof value !== "string" && !(value instanceof Date)) {
    invalid("Date formatting requires a date string.");
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) invalid("The source value is not a valid date.");
  return date;
}

function formatDate(value: unknown, format: "iso-date" | "iso-datetime" | "us-date" | "eu-date") {
  const date = dateValue(value);
  if (format === "iso-date") return date.toISOString().slice(0, 10);
  if (format === "iso-datetime") return date.toISOString();
  return new Intl.DateTimeFormat(format === "us-date" ? "en-US" : "en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function safeRegex(pattern: string) {
  if (!isSafeRegexPattern(pattern)) {
    invalid("The regular expression uses unsupported or potentially unsafe constructs.");
  }
  return new RegExp(pattern);
}

function compareValues(operator: string, value: unknown, comparison: unknown) {
  switch (operator) {
    case "equals": return value === comparison;
    case "notEquals": return value !== comparison;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      if (typeof value !== "number" || typeof comparison !== "number") {
        invalid("Ordered comparisons require numeric values.");
      }
      if (operator === "gt") return value > comparison;
      if (operator === "gte") return value >= comparison;
      if (operator === "lt") return value < comparison;
      return value <= comparison;
    }
    case "contains":
      if (typeof value === "string" && typeof comparison === "string") return value.includes(comparison);
      if (Array.isArray(value)) return value.includes(comparison);
      invalid("The contains condition requires a string or array value.");
    case "empty": return isEmpty(value);
    case "notEmpty": return !isEmpty(value);
    default: invalid("The conditional operator is unsupported.");
  }
}

function itemValue(item: unknown, path: string) {
  const result = getPath(item, path);
  if (!result.found) invalid(`Line item is missing ${path}.`);
  return finiteNumber(result.value);
}

function currencyRate(
  transform: Extract<MappingTransform, { type: "currencyConvert" }>,
  source: Record<string, unknown>,
) {
  if (transform.rates?.length && transform.datePath) {
    const dateResult = getPath(source, transform.datePath);
    if (!dateResult.found || typeof dateResult.value !== "string") {
      invalid("The date-based currency conversion requires a valid date field.");
    }
    const date = dateResult.value.slice(0, 10);
    const rate = transform.rates
      .filter((entry) => entry.effectiveDate <= date)
      .sort((left, right) => right.effectiveDate.localeCompare(left.effectiveDate))[0]?.rate;
    if (rate === undefined) invalid("No currency rate is available for the source date.");
    return rate;
  }
  if (transform.rate === undefined) invalid("The currency conversion rate is missing.");
  return transform.rate;
}

type ExpressionToken =
  | { kind: "number" | "string" | "identifier" | "operator" | "punctuation"; value: string };

function tokenizeExpression(expression: string): ExpressionToken[] {
  const tokens: ExpressionToken[] = [];
  let index = 0;
  while (index < expression.length) {
    if (/\s/.test(expression[index] ?? "")) {
      index += 1;
      continue;
    }
    const remaining = expression.slice(index);
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(remaining);
    if (number) {
      tokens.push({ kind: "number", value: number[0] });
      index += number[0].length;
    } else if (expression[index] === '"') {
      let end = index + 1;
      let escaped = false;
      for (; end < expression.length; end += 1) {
        const character = expression[end];
        if (character === '"' && !escaped) break;
        escaped = character === "\\" && !escaped;
        if (character !== "\\") escaped = false;
      }
      if (end >= expression.length) invalid("The expression contains an unterminated string.");
      const raw = expression.slice(index, end + 1);
      try {
        tokens.push({ kind: "string", value: JSON.parse(raw) as string });
      } catch {
        invalid("The expression contains an invalid string literal.");
      }
      index = end + 1;
    } else {
      const identifier = /^[A-Za-z_$][\w$]*(?:(?:\.[A-Za-z_$][\w$]*)|(?:\[\]))*/.exec(remaining);
      if (identifier) {
        tokens.push({ kind: "identifier", value: identifier[0] });
        index += identifier[0].length;
      } else {
        const operator = /^(?:===|!==|==|!=|>=|<=|&&|\|\||[+\-*/<>!])/.exec(remaining);
        if (operator) {
          tokens.push({ kind: "operator", value: operator[0] });
          index += operator[0].length;
        } else if ("(),".includes(expression[index] ?? "")) {
          tokens.push({ kind: "punctuation", value: expression[index] ?? "" });
          index += 1;
        } else {
          invalid("The expression contains an unsupported token.");
        }
      }
    }
    if (tokens.length > 128) invalid("The expression is too complex.");
  }
  return tokens;
}

function evaluateExpression(expression: string, source: Record<string, unknown>): unknown {
  const tokens = tokenizeExpression(expression);
  let index = 0;
  const peek = () => tokens[index];
  const consume = (value?: string) => {
    const token = tokens[index];
    if (!token || (value !== undefined && token.value !== value)) {
      invalid("The expression syntax is invalid.");
    }
    index += 1;
    return token;
  };

  function parsePrimary(): unknown {
    const token = peek();
    if (!token) invalid("The expression is incomplete.");
    if (token.kind === "number") {
      consume();
      return Number(token.value);
    }
    if (token.kind === "string") {
      consume();
      return token.value;
    }
    if (token.value === "(") {
      consume("(");
      const value = parseOr();
      consume(")");
      return value;
    }
    if (token.kind !== "identifier") invalid("The expression contains an unexpected token.");
    consume();
    if (token.value === "true") return true;
    if (token.value === "false") return false;
    if (token.value === "null") return null;

    if (peek()?.value === "(") {
      consume("(");
      const args: unknown[] = [];
      if (peek()?.value !== ")") {
        args.push(parseOr());
        while (peek()?.value === ",") {
          consume(",");
          args.push(parseOr());
        }
      }
      consume(")");
      return evaluateFunction(token.value, args);
    }

    if (token.value === "root" || token.value === "fields") return source;
    const path = token.value.replace(/^(?:root|fields)\./, "");
    const found = getPath(source, path);
    if (!found.found) invalid(`Expression source ${token.value} is missing.`);
    return found.value;
  }

  function parseUnary(): unknown {
    if (peek()?.value === "!") {
      consume("!");
      return !Boolean(parseUnary());
    }
    if (peek()?.value === "-") {
      consume("-");
      return -finiteNumber(parseUnary());
    }
    return parsePrimary();
  }

  function parseMultiply(): unknown {
    let value = parseUnary();
    while (peek()?.value === "*" || peek()?.value === "/") {
      const operator = consume().value;
      const right = finiteNumber(parseUnary());
      const left = finiteNumber(value);
      if (operator === "/" && right === 0) invalid("The expression cannot divide by zero.");
      value = operator === "*" ? left * right : left / right;
      if (!Number.isFinite(value)) invalid("The expression result is not finite.");
    }
    return value;
  }

  function parseAdd(): unknown {
    let value = parseMultiply();
    while (peek()?.value === "+" || peek()?.value === "-") {
      const operator = consume().value;
      const right = parseMultiply();
      if (operator === "+" && (typeof value === "string" || typeof right === "string")) {
        value = scalarText(value) + scalarText(right);
      } else {
        const leftNumber = finiteNumber(value);
        const rightNumber = finiteNumber(right);
        value = operator === "+" ? leftNumber + rightNumber : leftNumber - rightNumber;
        if (!Number.isFinite(value)) invalid("The expression result is not finite.");
      }
    }
    return value;
  }

  function parseComparison(): unknown {
    const left = parseAdd();
    const operator = peek()?.value;
    if (!operator || !["==", "===", "!=", "!==", ">", ">=", "<", "<="].includes(operator)) return left;
    consume();
    const right = parseAdd();
    if (operator === "==" || operator === "===") return left === right;
    if (operator === "!=" || operator === "!==") return left !== right;
    if (typeof left !== "number" || typeof right !== "number") {
      invalid("Expression ordering comparisons require numeric values.");
    }
    if (operator === ">") return left > right;
    if (operator === ">=") return left >= right;
    if (operator === "<") return left < right;
    return left <= right;
  }

  function parseAnd(): unknown {
    let value = parseComparison();
    while (peek()?.value === "&&") {
      consume("&&");
      const right = parseComparison();
      value = Boolean(value) && Boolean(right);
    }
    return value;
  }

  function parseOr(): unknown {
    let value = parseAnd();
    while (peek()?.value === "||") {
      consume("||");
      const right = parseAnd();
      value = Boolean(value) || Boolean(right);
    }
    return value;
  }

  const result = parseOr();
  if (index !== tokens.length) invalid("The expression has trailing input.");
  return result;
}

function evaluateFunction(name: string, args: unknown[]): unknown {
  if (name === "upper" || name === "lower" || name === "trim") {
    if (args.length !== 1 || typeof args[0] !== "string") {
      invalid(`${name} requires one string argument.`);
    }
    if (name === "upper") return args[0].toUpperCase();
    if (name === "lower") return args[0].toLowerCase();
    return args[0].trim();
  }
  if (name === "round") {
    if (args.length < 1 || args.length > 2) invalid("round requires a number and optional decimal places.");
    const decimals = args[1] === undefined ? 0 : finiteNumber(args[1]);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) {
      invalid("round decimal places must be an integer from 0 to 12.");
    }
    return roundNumber(finiteNumber(args[0]), decimals, "round");
  }
  if (name === "sum") {
    if (args.length !== 1 || !Array.isArray(args[0])) invalid("sum requires one array argument.");
    return args[0].reduce((total: number, value: unknown) => total + finiteNumber(value), 0);
  }
  if (name === "count") {
    if (args.length !== 1 || (!Array.isArray(args[0]) && !isRecord(args[0]))) {
      invalid("count requires one array or object argument.");
    }
    return Array.isArray(args[0]) ? args[0].length : Object.keys(args[0]).length;
  }
  if (name === "concat") return args.map(scalarText).join("");
  if (name === "coalesce") return args.find((value) => !isEmpty(value)) ?? null;
  if (name === "if") {
    if (args.length !== 3) invalid("if requires a condition, a true value and a false value.");
    return args[0] ? args[1] : args[2];
  }
  invalid(`Expression function ${name} is not supported.`);
}

function applyTransform(
  transform: MappingTransform,
  value: unknown,
  source: Record<string, unknown>,
  lookupTables: LookupTables,
): unknown {
  switch (transform.type) {
    case "identity":
      if (value === undefined) invalid("The mapped source field is missing.");
      return value;
    case "constant":
      return structuredClone(transform.value);
    case "rename": {
      if (!isRecord(value) || !Object.hasOwn(value, transform.from)) {
        invalid(`The object to rename does not contain ${transform.from}.`);
      }
      if (transform.from === transform.to) return { ...value };
      const result = Object.fromEntries(Object.entries(value).filter(([key]) => key !== transform.from));
      result[transform.to] = value[transform.from];
      return result;
    }
    case "formatDate":
      return formatDate(value, transform.format);
    case "numberFormat": {
      const number = finiteNumber(value);
      return transform.grouping
        ? new Intl.NumberFormat("en-US", {
          useGrouping: true,
          minimumFractionDigits: transform.decimals,
          maximumFractionDigits: transform.decimals,
        }).format(number)
        : number.toFixed(transform.decimals);
    }
    case "round":
      return roundNumber(finiteNumber(value), transform.decimals, transform.mode);
    case "uppercase":
      if (typeof value !== "string") invalid("Uppercase requires a string value.");
      return value.toUpperCase();
    case "lowercase":
      if (typeof value !== "string") invalid("Lowercase requires a string value.");
      return value.toLowerCase();
    case "trim":
      if (typeof value !== "string") invalid("Trim requires a string value.");
      return value.trim();
    case "concat": {
      const parts = transform.sourcePaths.map((path) => {
        const found = getPath(source, path);
        if (!found.found) invalid(`Concatenate source ${path} is missing.`);
        return scalarText(found.value);
      });
      return parts.join(transform.separator);
    }
    case "split":
      if (typeof value !== "string") invalid("Split requires a string value.");
      return value.split(transform.separator);
    case "regexExtract": {
      if (typeof value !== "string") invalid("Regular expression extraction requires a string value.");
      if (value.length > 4_096) invalid("The source value is too long for regular expression extraction.");
      const match = safeRegex(transform.pattern).exec(value);
      const extracted = match?.[transform.group];
      if (extracted === undefined) invalid("The regular expression did not match the requested group.");
      return extracted;
    }
    case "lookup": {
      const table = lookupTables[transform.tableId];
      if (!table) invalid(`Lookup table ${transform.tableId} is unavailable.`);
      const key = scalarText(value);
      if (Object.hasOwn(table, key)) return table[key];
      if (Object.hasOwn(transform, "defaultValue")) return transform.defaultValue;
      invalid(`Lookup table ${transform.tableId} has no value for the source key.`);
    }
    case "conditional":
      return structuredClone(compareValues(transform.operator, value, transform.compareValue)
        ? transform.thenValue
        : transform.elseValue);
    case "currencyConvert": {
      const amount = finiteNumber(value);
      const result = amount * currencyRate(transform, source);
      if (!Number.isFinite(result)) invalid("The converted currency amount is outside the supported range.");
      return roundNumber(result, transform.decimals, "round");
    }
    case "sumLineItems": {
      if (!Array.isArray(value)) invalid("Line-item sum requires an array value.");
      const sum = value.reduce((total, item) =>
        total + (transform.valuePath ? itemValue(item, transform.valuePath) : finiteNumber(item)), 0);
      if (!Number.isFinite(sum)) invalid("The line-item sum is outside the supported range.");
      return sum;
    }
    case "countLineItems":
      if (!Array.isArray(value)) invalid("Line-item count requires an array value.");
      return value.length;
    case "defaultIfEmpty":
      return isEmpty(value) ? structuredClone(transform.value) : value;
    case "expression":
      return evaluateExpression(transform.expression, source);
  }
}

function setDestinationPath(target: Record<string, unknown>, path: string, value: unknown) {
  const segments = safeSegments(path);
  let current = target;
  for (const segment of segments.slice(0, -1)) {
    const existing = current[segment];
    if (existing === undefined) {
      current[segment] = {};
    } else if (!isRecord(existing)) {
      invalid(`Destination path ${path} conflicts with another mapped field.`);
    }
    current = current[segment] as Record<string, unknown>;
  }
  const finalSegment = segments.at(-1);
  if (!finalSegment) invalid(`Destination path ${path} is invalid.`);
  if (Object.hasOwn(current, finalSegment)) {
    invalid(`Destination path ${path} is assigned more than once.`);
  }
  current[finalSegment] = value;
}

export function executeMappingRules(
  sourceFields: Record<string, unknown>,
  rulesValue: unknown,
  lookupTables: LookupTables = {},
  destinationSchema?: ZodType,
) {
  const parsed = mappingRulesSchema.safeParse(rulesValue);
  if (!parsed.success) invalid("The saved mapping rules are invalid.");
  let source: Record<string, unknown>;
  try {
    source = restoreExtractedData(Object.entries(sourceFields).map(([path, value]) => ({ path, value })));
  } catch {
    invalid("The extracted field paths cannot be converted for mapping.");
  }

  let output: Record<string, unknown>;
  if (parsed.data.length === 0) {
    output = source;
  } else {
    const mapped: Record<string, unknown> = {};
    for (const rule of parsed.data) {
      const sourceValue = rule.sourcePath ? getPath(source, rule.sourcePath) : { found: false };
      const transform = rule.transform;
      const canHandleMissing = transform.type === "constant"
        || transform.type === "concat"
        || transform.type === "expression"
        || transform.type === "defaultIfEmpty";
      if (rule.sourcePath && !sourceValue.found && !canHandleMissing) {
        invalid(`Mapped source field ${rule.sourcePath} is missing.`);
      }
      const mappedValue = applyTransform(
        transform,
        sourceValue.value,
        source,
        lookupTables,
      );
      setDestinationPath(mapped, rule.destinationPath, mappedValue);
    }
    output = mapped;
  }
  if (destinationSchema && !destinationSchema.safeParse(output).success) {
    invalid("Mapped output does not match the connector destination schema.");
  }
  return output;
}
