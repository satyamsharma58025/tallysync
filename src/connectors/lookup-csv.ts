export const MAX_LOOKUP_CSV_ENTRIES = 10_000;
export const MAX_LOOKUP_CSV_BYTES = 2 * 1024 * 1024;
const MAX_LOOKUP_VALUE_LENGTH = 10_000;

export class LookupCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LookupCsvError";
  }
}

function parseRows(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let closedQuote = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] ?? "";
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (closedQuote && character !== "," && character !== "\r" && character !== "\n") {
      if (character !== " " && character !== "\t") {
        throw new LookupCsvError("Unexpected content after a quoted CSV value.");
      }
      continue;
    }
    if (character === '"') {
      if (cell.length) throw new LookupCsvError("CSV quotes must surround a complete field.");
      inQuotes = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
      closedQuote = false;
    } else if (character === "\r" || character === "\n") {
      row.push(cell);
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
      cell = "";
      closedQuote = false;
      if (character === "\r" && text[index + 1] === "\n") index += 1;
    } else {
      cell += character;
    }
  }

  if (inQuotes) throw new LookupCsvError("The CSV contains an unterminated quoted value.");
  if (cell.length || row.length) {
    row.push(cell);
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}

export function parseLookupCsv(text: string) {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (source.includes("\0")) throw new LookupCsvError("The CSV contains a null character.");
  const rows = parseRows(source);
  const header = rows.shift();
  if (!header || header.length !== 2
    || header[0]?.trim().toLowerCase() !== "key"
    || header[1]?.trim().toLowerCase() !== "value") {
    throw new LookupCsvError("The CSV must start with the two columns key,value.");
  }
  if (!rows.length) throw new LookupCsvError("The CSV must include at least one data row.");
  if (rows.length > MAX_LOOKUP_CSV_ENTRIES) {
    throw new LookupCsvError(`The CSV cannot contain more than ${MAX_LOOKUP_CSV_ENTRIES} entries.`);
  }

  const seen = new Set<string>();
  return rows.map((columns, index) => {
    if (columns.length !== 2) {
      throw new LookupCsvError(`CSV row ${index + 2} must contain exactly two columns.`);
    }
    const key = columns[0]?.trim() ?? "";
    const value = columns[1] ?? "";
    if (!key || key.length > 500) {
      throw new LookupCsvError(`CSV row ${index + 2} has an empty or oversized key.`);
    }
    if (value.length > MAX_LOOKUP_VALUE_LENGTH) {
      throw new LookupCsvError(`CSV row ${index + 2} has an oversized value.`);
    }
    if (seen.has(key)) throw new LookupCsvError(`CSV contains duplicate key ${key}.`);
    seen.add(key);
    return { key, value };
  });
}
