import { z } from "zod";
import { ConnectorError } from "../errors";
import type { Connector } from "../types";
import { restoreExtractedData } from "../../extraction/field-values";
import { safeHttpClient } from "../webhook/safe-http";

export const GOOGLE_SHEETS_SCOPES = ["https://www.googleapis.com/auth/drive.file"] as const;
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_SHEETS_API = "https://sheets.googleapis.com/v4";
const IDEMPOTENCY_COLUMN = "__tallysync_idempotency_key";
const MAX_ROWS_PER_DELIVERY = 1_000;
const MAX_COLUMNS_PER_DELIVERY = 500;

const googleSheetsConfigSchema = z.object({
  spreadsheetId: z.string().min(1).max(256),
  sheetTitle: z.string().min(1).max(100),
  mode: z.enum(["append", "upsert"]).default("append"),
  keyColumn: z.string().min(1).max(200).optional(),
  refreshToken: z.string().min(1).meta({ writeOnly: true }),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1).meta({ writeOnly: true }),
}).superRefine((config, context) => {
  if (config.mode === "upsert" && !config.keyColumn) {
    context.addIssue({
      code: "custom",
      path: ["keyColumn"],
      message: "A key column is required for upsert mode.",
    });
  }
});

export type GoogleSheetsConfig = z.infer<typeof googleSheetsConfigSchema>;
type HttpClient = typeof safeHttpClient;
type SheetRow = Record<string, unknown>;

interface GoogleTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oauthError(error: unknown) {
  if (error instanceof ConnectorError) return error;
  return new ConnectorError("NETWORK_ERROR", "Google authorization could not be completed.", true);
}

function readTokenResponse(body: string, requireRefreshToken: boolean): GoogleTokens {
  let token: unknown;
  try {
    token = JSON.parse(body);
  } catch {
    throw new ConnectorError("AUTHENTICATION_FAILED", "Google returned an invalid OAuth token response.", false);
  }
  if (!isRecord(token) || typeof token.access_token !== "string" || !token.access_token) {
    throw new ConnectorError("AUTHENTICATION_FAILED", "Google did not return an access token.", false);
  }
  if (requireRefreshToken && (typeof token.refresh_token !== "string" || !token.refresh_token)) {
    throw new ConnectorError(
      "AUTHENTICATION_FAILED",
      "Google did not return an offline refresh token; reconnect and grant offline access.",
      false,
    );
  }
  return {
    accessToken: token.access_token,
    refreshToken: typeof token.refresh_token === "string" ? token.refresh_token : "",
    expiresIn: typeof token.expires_in === "number" ? token.expires_in : undefined,
  };
}

function throwForGoogleStatus(status: number) {
  if (status === 401) throw new ConnectorError("AUTHENTICATION_FAILED", "Google rejected the connector authorization.", false);
  if (status === 403) throw new ConnectorError("AUTHORIZATION_FAILED", "Google denied access to the selected spreadsheet.", false);
  if (status === 408) throw new ConnectorError("NETWORK_TIMEOUT", "Google did not respond in time.", true);
  if (status === 429) throw new ConnectorError("RATE_LIMITED", "Google is rate-limiting this connector.", true);
  if (status >= 500) throw new ConnectorError("HTTP_5XX", `Google returned HTTP ${status}.`, true);
  throw new ConnectorError("HTTP_4XX", `Google returned HTTP ${status}.`, false);
}

export function createGoogleSheetsAuthorizationUrl(
  clientId: string,
  redirectUri: string,
  state: string,
) {
  if (!clientId || !state || state.length < 32) {
    throw new ConnectorError("INVALID_CREDENTIALS", "Google OAuth client details or state are invalid.", false);
  }
  let redirect: URL;
  try {
    redirect = new URL(redirectUri);
  } catch {
    throw new ConnectorError("INVALID_CREDENTIALS", "The Google OAuth redirect URI is invalid.", false);
  }
  if (redirect.protocol !== "https:" && redirect.hostname !== "localhost") {
    throw new ConnectorError("INVALID_CREDENTIALS", "The Google OAuth redirect URI must use HTTPS.", false);
  }
  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.searchParams.set("client_id", clientId);
  authorizationUrl.searchParams.set("redirect_uri", redirect.toString());
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("scope", GOOGLE_SHEETS_SCOPES.join(" "));
  authorizationUrl.searchParams.set("access_type", "offline");
  authorizationUrl.searchParams.set("include_granted_scopes", "true");
  authorizationUrl.searchParams.set("prompt", "consent");
  authorizationUrl.searchParams.set("state", state);
  return authorizationUrl.toString();
}

export async function exchangeGoogleSheetsAuthorizationCode(
  input: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  },
  client: HttpClient = safeHttpClient,
) {
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.clientId,
    client_secret: input.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  try {
    const response = await client.request(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      timeoutMs: 10_000,
      maxResponseBytes: 32 * 1024,
      maxRedirects: 0,
    });
    if (response.status < 200 || response.status >= 300) throwForGoogleStatus(response.status);
    return readTokenResponse(response.body, true);
  } catch (error) {
    throw oauthError(error);
  }
}

export async function refreshGoogleSheetsAccessToken(
  config: Pick<GoogleSheetsConfig, "refreshToken" | "clientId" | "clientSecret">,
  client: HttpClient = safeHttpClient,
) {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: config.refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });
  try {
    const response = await client.request(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      timeoutMs: 10_000,
      maxResponseBytes: 32 * 1024,
      maxRedirects: 0,
    });
    if (response.status < 200 || response.status >= 300) throwForGoogleStatus(response.status);
    return readTokenResponse(response.body, false).accessToken;
  } catch (error) {
    throw oauthError(error);
  }
}

function encodeSegment(value: string) {
  return encodeURIComponent(value);
}

function quotedTabName(sheetTitle: string) {
  return `'${sheetTitle.replaceAll("'", "''")}'`;
}

function valuesUrl(spreadsheetId: string, range: string) {
  return `${GOOGLE_SHEETS_API}/spreadsheets/${encodeSegment(spreadsheetId)}/values/${encodeSegment(range)}`;
}

async function googleRequest(
  client: HttpClient,
  accessToken: string,
  url: string | URL,
  method: string,
  body?: unknown,
) {
  const response = await client.request(url, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    timeoutMs: 10_000,
    maxResponseBytes: 1024 * 1024,
    maxRedirects: 0,
  });
  if (response.status < 200 || response.status >= 300) throwForGoogleStatus(response.status);
  if (!response.body) return {};
  try {
    const parsed: unknown = JSON.parse(response.body);
    if (!isRecord(parsed)) throw new Error("Google response is not an object.");
    return parsed;
  } catch {
    throw new ConnectorError("SERVICE_UNAVAILABLE", "Google returned an invalid API response.", true);
  }
}

async function accessToken(config: GoogleSheetsConfig, client: HttpClient) {
  return refreshGoogleSheetsAccessToken(config, client);
}

async function getSpreadsheetTabs(
  config: Pick<GoogleSheetsConfig, "spreadsheetId">,
  accessTokenValue: string,
  client: HttpClient,
) {
  const url = new URL(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeSegment(config.spreadsheetId)}`);
  url.searchParams.set("fields", "sheets.properties.title");
  const response = await googleRequest(client, accessTokenValue, url, "GET");
  if (!Array.isArray(response.sheets)) {
    throw new ConnectorError("DESTINATION_REJECTED", "Google did not return spreadsheet tabs.", false);
  }
  return response.sheets.flatMap((sheet) => {
    if (!isRecord(sheet) || !isRecord(sheet.properties) || typeof sheet.properties.title !== "string") return [];
    return [sheet.properties.title];
  });
}

export async function listGoogleSheetsTabs(
  config: GoogleSheetsConfig,
  client: HttpClient = safeHttpClient,
) {
  const token = await accessToken(config, client);
  return getSpreadsheetTabs(config, token, client);
}

function flattenRecord(
  value: Record<string, unknown>,
  prefix = "",
  skippedArrays = new Set<string>(),
): SheetRow {
  const output: SheetRow = {};
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (skippedArrays.has(path)) continue;
    if (isRecord(child)) {
      Object.assign(output, flattenRecord(child, path, skippedArrays));
    } else {
      output[path] = child;
    }
  }
  return output;
}

function findLineItemArrays(value: unknown, prefix = ""): Array<{ path: string; items: Record<string, unknown>[] }> {
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(child) && child.length > 0 && child.every(isRecord)) {
      return [{ path, items: child }];
    }
    if (isRecord(child)) return findLineItemArrays(child, path);
    return [];
  });
}

function buildRows(payload: unknown) {
  if (!isRecord(payload) || !isRecord(payload.fields)) {
    throw new ConnectorError("INVALID_MAPPING", "Google Sheets requires extracted fields.", false);
  }
  let data: Record<string, unknown>;
  try {
    data = restoreExtractedData(Object.entries(payload.fields).map(([path, value]) => ({ path, value })));
  } catch {
    throw new ConnectorError("INVALID_MAPPING", "The extracted field paths cannot be converted to rows.", false);
  }
  const lineArrays = findLineItemArrays(data);
  if (lineArrays.length > 1) {
    throw new ConnectorError("INVALID_MAPPING", "Only one line-item array can be exported to a sheet.", false);
  }
  const lineArray = lineArrays[0];
  const base = flattenRecord(data, "", lineArray ? new Set([lineArray.path]) : new Set());
  const rows = lineArray
    ? lineArray.items.map((item) => ({
      ...base,
      ...flattenRecord(item, lineArray.path),
    }))
    : [base];
  if (rows.length === 0) rows.push(base);
  if (rows.length > MAX_ROWS_PER_DELIVERY) {
    throw new ConnectorError("INVALID_MAPPING", "This document contains too many rows for one delivery.", false);
  }
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (columns.length === 0 || columns.length > MAX_COLUMNS_PER_DELIVERY) {
    throw new ConnectorError("INVALID_MAPPING", "The sheet output must contain between 1 and 500 columns.", false);
  }
  if (columns.includes(IDEMPOTENCY_COLUMN)) {
    throw new ConnectorError("INVALID_MAPPING", "The output uses a reserved Google Sheets column name.", false);
  }
  return { rows, columns };
}

function columnName(index: number) {
  let remaining = index + 1;
  let name = "";
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return name;
}

function sheetValue(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return JSON.stringify(value) ?? "";
}

function valuesForRow(row: SheetRow, headers: string[], idempotencyKey?: string) {
  return headers.map((header) => header === IDEMPOTENCY_COLUMN && idempotencyKey
    ? idempotencyKey
    : sheetValue(row[header]));
}

async function readValues(
  client: HttpClient,
  token: string,
  spreadsheetId: string,
  range: string,
) {
  const url = new URL(valuesUrl(spreadsheetId, range));
  url.searchParams.set("majorDimension", "ROWS");
  const response = await googleRequest(client, token, url, "GET");
  return Array.isArray(response.values) && Array.isArray(response.values[0])
    ? response.values[0].map((value) => String(value ?? ""))
    : [];
}

async function writeValues(
  client: HttpClient,
  token: string,
  spreadsheetId: string,
  range: string,
  method: "PUT" | "POST",
  body: unknown,
  suffix = "",
) {
  const url = new URL(valuesUrl(spreadsheetId, range) + suffix);
  url.searchParams.set("valueInputOption", "RAW");
  if (suffix === ":append") url.searchParams.set("insertDataOption", "INSERT_ROWS");
  return googleRequest(client, token, url, method, body);
}

async function appendRows(
  client: HttpClient,
  token: string,
  config: GoogleSheetsConfig,
  headers: string[],
  rows: SheetRow[],
  idempotencyKey: string,
) {
  const endColumn = columnName(headers.length - 1);
  const range = `${quotedTabName(config.sheetTitle)}!A1:${endColumn}`;
  const url = new URL(valuesUrl(config.spreadsheetId, range) + ":append");
  url.searchParams.set("valueInputOption", "RAW");
  url.searchParams.set("insertDataOption", "INSERT_ROWS");
  return googleRequest(client, token, url, "POST", {
    majorDimension: "ROWS",
    values: rows.map((row) => valuesForRow(row, headers, idempotencyKey)),
  });
}

async function updateRows(
  client: HttpClient,
  token: string,
  config: GoogleSheetsConfig,
  headers: string[],
  updates: Array<{ rowNumber: number; values: Array<string | number | boolean> }>,
) {
  if (updates.length === 0) return {};
  const endColumn = columnName(headers.length - 1);
  const data = updates.map(({ rowNumber, values }) => ({
    range: `${quotedTabName(config.sheetTitle)}!A${rowNumber}:${endColumn}${rowNumber}`,
    majorDimension: "ROWS",
    values: [values],
  }));
  const url = new URL(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeSegment(config.spreadsheetId)}/values:batchUpdate`);
  return googleRequest(client, token, url, "POST", {
    valueInputOption: "RAW",
    data,
  });
}

async function ensureHeaders(
  client: HttpClient,
  token: string,
  config: GoogleSheetsConfig,
  columns: string[],
) {
  const range = `${quotedTabName(config.sheetTitle)}!1:1`;
  const existing = (await readValues(client, token, config.spreadsheetId, range))
    .map((value) => value.trim());
  while (existing.at(-1) === "") existing.pop();
  const namedHeaders = existing.filter(Boolean);
  if (new Set(namedHeaders).size !== namedHeaders.length) {
    throw new ConnectorError("INVALID_MAPPING", "The spreadsheet has duplicate header names.", false);
  }
  const headers = [...existing];
  for (const column of columns) {
    if (!headers.includes(column)) headers.push(column);
  }
  if (config.mode === "append" && !headers.includes(IDEMPOTENCY_COLUMN)) {
    headers.push(IDEMPOTENCY_COLUMN);
  }
  if (config.mode === "upsert" && config.keyColumn && !headers.includes(config.keyColumn)) {
    throw new ConnectorError("REQUIRED_FIELD_MISSING", `The spreadsheet is missing key column ${config.keyColumn}.`, false);
  }
  if (headers.length > MAX_COLUMNS_PER_DELIVERY) {
    throw new ConnectorError("INVALID_MAPPING", "The spreadsheet contains too many columns.", false);
  }
  if (headers.length !== existing.length) {
    const endColumn = columnName(headers.length - 1);
    await writeValues(
      client,
      token,
      config.spreadsheetId,
      `${quotedTabName(config.sheetTitle)}!A1:${endColumn}1`,
      "PUT",
      { majorDimension: "ROWS", values: [headers] },
    );
  }
  return headers;
}

async function deliverAppend(
  client: HttpClient,
  token: string,
  config: GoogleSheetsConfig,
  headers: string[],
  rows: SheetRow[],
  idempotencyKey: string,
) {
  const keyIndex = headers.indexOf(IDEMPOTENCY_COLUMN);
  const idempotencyColumn = columnName(keyIndex);
  const existingKeys = await readValues(
    client,
    token,
    config.spreadsheetId,
    `${quotedTabName(config.sheetTitle)}!${idempotencyColumn}2:${idempotencyColumn}`,
  );
  const existingRow = existingKeys.findIndex((key) => key === idempotencyKey);
  if (existingRow >= 0) {
    return { status: "delivered" as const, duplicate: true, externalId: `${idempotencyColumn}${existingRow + 2}` };
  }
  const response = await appendRows(client, token, config, headers, rows, idempotencyKey);
  const updates = isRecord(response.updates) ? response.updates : {};
  return {
    status: "delivered" as const,
    duplicate: false,
    externalId: typeof updates.updatedRange === "string" ? updates.updatedRange : undefined,
  };
}

async function deliverUpsert(
  client: HttpClient,
  token: string,
  config: GoogleSheetsConfig,
  headers: string[],
  rows: SheetRow[],
) {
  const keyColumn = config.keyColumn;
  if (!keyColumn) throw new ConnectorError("REQUIRED_FIELD_MISSING", "An upsert key column is required.", false);
  const keyIndex = headers.indexOf(keyColumn);
  if (keyIndex < 0) throw new ConnectorError("REQUIRED_FIELD_MISSING", `The output does not contain key column ${keyColumn}.`, false);
  const keyColumnName = columnName(keyIndex);
  const existingKeys = await readValues(
    client,
    token,
    config.spreadsheetId,
    `${quotedTabName(config.sheetTitle)}!${keyColumnName}2:${keyColumnName}`,
  );
  const existingRows = new Map<string, number>();
  existingKeys.forEach((value, index) => {
    if (value && !existingRows.has(value)) existingRows.set(value, index + 2);
  });
  const seen = new Set<string>();
  const updates: Array<{ rowNumber: number; values: Array<string | number | boolean> }> = [];
  const additions: SheetRow[] = [];
  for (const row of rows) {
    const keyValue = row[keyColumn];
    if (keyValue === undefined || keyValue === null || String(keyValue) === "") {
      throw new ConnectorError("REQUIRED_FIELD_MISSING", `An output row is missing key column ${keyColumn}.`, false);
    }
    const key = String(keyValue);
    if (seen.has(key)) {
      throw new ConnectorError("INVALID_MAPPING", `Output rows contain duplicate upsert key ${keyColumn}.`, false);
    }
    seen.add(key);
    const existingRow = existingRows.get(key);
    if (existingRow) {
      updates.push({ rowNumber: existingRow, values: valuesForRow(row, headers) });
    } else {
      additions.push(row);
    }
  }
  await updateRows(client, token, config, headers, updates);
  let externalId = updates.length ? `${keyColumnName}${updates[0]?.rowNumber}` : undefined;
  if (additions.length > 0) {
    const appended = await appendRows(
      client,
      token,
      config,
      headers,
      additions,
      "",
    );
    const result = isRecord(appended.updates) ? appended.updates : {};
    if (typeof result.updatedRange === "string") externalId = result.updatedRange;
  }
  return { status: "delivered" as const, externalId };
}

export interface GoogleSheetsConnector extends Connector<GoogleSheetsConfig> {
  listTabs(config: GoogleSheetsConfig): Promise<string[]>;
}

export function createGoogleSheetsConnector(client: HttpClient = safeHttpClient): GoogleSheetsConnector {
  return {
    id: "google-sheets",
    name: "Google Sheets",
    category: "spreadsheet",
    authType: "oauth2",
    configSchema: googleSheetsConfigSchema,
    mappingTargetSchema: z.record(z.string(), z.unknown()),
    async test(config) {
      const token = await accessToken(config, client);
      const tabs = await getSpreadsheetTabs(config, token, client);
      if (!tabs.includes(config.sheetTitle)) {
        throw new ConnectorError("INVALID_MAPPING", "The selected worksheet does not exist in this spreadsheet.", false);
      }
      return { status: "ok", details: { tabCount: tabs.length } };
    },
    async listTabs(config) {
      const token = await accessToken(config, client);
      return getSpreadsheetTabs(config, token, client);
    },
    async dryRun(payload, config) {
      const { rows, columns } = buildRows(payload);
      const headers = config.mode === "append" ? [...columns, IDEMPOTENCY_COLUMN] : columns;
      if (config.mode === "upsert" && (!config.keyColumn || !headers.includes(config.keyColumn))) {
        throw new ConnectorError("REQUIRED_FIELD_MISSING", "The upsert key column is not present in the output.", false);
      }
      return {
        supported: true,
        request: {
          mode: config.mode,
          spreadsheetId: config.spreadsheetId,
          sheetTitle: config.sheetTitle,
          headers,
          values: rows.map((row) => valuesForRow(row, headers, "[IDEMPOTENCY_KEY]")),
          operations: config.mode === "append"
            ? ["read idempotency marker", "append rows"]
            : ["read key column", "update matching rows or append new rows"],
        },
        message: "Dry run formats rows locally; no Google API request is sent.",
      };
    },
    async deliver(payload, config, context) {
      const { rows, columns } = buildRows(payload);
      const token = await accessToken(config, client);
      const headers = await ensureHeaders(client, token, config, columns);
      const result = config.mode === "append"
        ? await deliverAppend(client, token, config, headers, rows, context.idempotencyKey)
        : await deliverUpsert(client, token, config, headers, rows);
      return {
        status: "delivered",
        externalId: result.externalId,
        response: { mode: config.mode, duplicate: "duplicate" in result ? result.duplicate : false },
        retryable: false,
      };
    },
  };
}

export const googleSheetsConnector = createGoogleSheetsConnector();
