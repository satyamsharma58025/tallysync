import writeExcelFile from "write-excel-file/node";
import { z } from "zod";
import { ConnectorError } from "../errors";
import type { Connector, ConnectorRenderedOutput } from "../types";

const downloadFormatSchema = z.enum(["json", "csv", "xlsx", "xml"]);

interface DownloadPayload {
  document: string;
  template: { key: string; version: number };
  data: unknown;
  fields: Array<{ path: string; value: unknown }>;
}

function isDownloadPayload(value: unknown): value is DownloadPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<DownloadPayload>;
  return typeof payload.document === "string"
    && typeof payload.template?.key === "string"
    && typeof payload.template.version === "number"
    && Array.isArray(payload.fields)
    && payload.fields.every((field) =>
      field !== null
      && typeof field === "object"
      && typeof field.path === "string"
      && "value" in field,
    );
}

function displayValue(value: unknown) {
  if (typeof value === "string") return value;
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value) ?? "";
}

function csvCell(value: unknown) {
  let text = displayValue(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

function xmlEscape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function outputFilename(name: string, format: string) {
  const stem = name.replace(/\.[^.]+$/, "").replace(/[^\x20-\x7e"\\/]/g, "_").slice(0, 180);
  return `${stem || "extraction"}.${format}`;
}

async function renderOutput(
  payloadValue: unknown,
  formatValue: string,
): Promise<ConnectorRenderedOutput> {
  const payload = isDownloadPayload(payloadValue) ? payloadValue : null;
  const format = downloadFormatSchema.safeParse(formatValue);
  if (!payload || !format.success) {
    throw new ConnectorError("INVALID_MAPPING", "The download request is invalid.", false);
  }

  const filename = outputFilename(payload.document, format.data);
  if (format.data === "json") {
    return {
      body: JSON.stringify({
        document: payload.document,
        template: payload.template,
        data: payload.data,
      }),
      contentType: "application/json; charset=utf-8",
      filename,
    };
  }

  if (format.data === "csv") {
    return {
      body: [
        `${csvCell("path")},${csvCell("value")}`,
        ...payload.fields.map((field) => `${csvCell(field.path)},${csvCell(field.value)}`),
      ].join("\r\n"),
      contentType: "text/csv; charset=utf-8",
      filename,
    };
  }

  if (format.data === "xml") {
    const fields = payload.fields.map((field) =>
      `    <field path="${xmlEscape(field.path)}">${xmlEscape(displayValue(field.value))}</field>`,
    ).join("\n");
    return {
      body: [
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
        "<extraction>",
        `  <document>${xmlEscape(payload.document)}</document>`,
        `  <template key="${xmlEscape(payload.template.key)}" version="${payload.template.version}"/>`,
        "  <fields>",
        fields,
        "  </fields>",
        "</extraction>",
        "",
      ].join("\n"),
      contentType: "application/xml; charset=utf-8",
      filename,
    };
  }

  const workbook = await writeExcelFile(payload.fields.map((field) => ({
    path: field.path,
    value: displayValue(field.value),
  })), {
    sheet: "Approved extraction",
    columns: [
      { header: "Path", value: (row) => row.path, width: 40 },
      { header: "Value", value: (row) => row.value, width: 60 },
    ],
  }).toBuffer();
  return {
    body: new Uint8Array(workbook),
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    filename,
  };
}

export const downloadConnector: Connector<Record<string, unknown>> = {
  id: "download",
  name: "Download",
  category: "export",
  authType: "none",
  configSchema: z.object({}),
  async test() {
    return { status: "ok" };
  },
  async dryRun(payload) {
    const result = await renderOutput(payload, "json");
    return { supported: true, response: { filename: result.filename, contentType: result.contentType } };
  },
  async deliver() {
    throw new ConnectorError(
      "INVALID_MAPPING",
      "Download exports are generated on demand and cannot be queued as deliveries.",
      false,
    );
  },
  renderOutput,
};
