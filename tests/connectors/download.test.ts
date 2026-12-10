import { describe, expect, it } from "vitest";
import { downloadConnector } from "../../src/connectors/download";

const payload = {
  document: "invoice.pdf",
  template: { key: "invoice", version: 1 },
  data: { total: 42, vendor: "Example" },
  fields: [
    { path: "total", value: 42 },
    { path: "vendor", value: "Example" },
  ],
};

describe("download connector", () => {
  it("renders JSON and CSV while preserving existing export shapes and formula safety", async () => {
    const json = await downloadConnector.renderOutput?.(payload, "json");
    expect(json).toMatchObject({
      contentType: "application/json; charset=utf-8",
      filename: "invoice.json",
    });
    expect(JSON.parse(json?.body as string)).toEqual({
      document: "invoice.pdf",
      template: { key: "invoice", version: 1 },
      data: payload.data,
    });

    const csv = await downloadConnector.renderOutput?.({
      ...payload,
      fields: [{ path: "vendor", value: "=HYPERLINK(\"https://example.invalid\")" }],
    }, "csv");
    expect(csv?.contentType).toBe("text/csv; charset=utf-8");
    expect(csv?.body).toContain("'=HYPERLINK");
  });

  it("renders XLSX and well-formed escaped XML", async () => {
    const xlsx = await downloadConnector.renderOutput?.(payload, "xlsx");
    expect(xlsx?.contentType).toContain("spreadsheetml.sheet");
    expect(xlsx?.body).toBeInstanceOf(Uint8Array);

    const xml = await downloadConnector.renderOutput?.({
      ...payload,
      document: "invoice & receipt.pdf",
      fields: [{ path: "vendor<name", value: "A&B" }],
    }, "xml");
    expect(xml?.contentType).toBe("application/xml; charset=utf-8");
    expect(xml?.body).toContain("invoice &amp; receipt.pdf");
    expect(xml?.body).toContain('path="vendor&lt;name">A&amp;B');
  });

  it("rejects invalid formats and queued delivery attempts", async () => {
    await expect(downloadConnector.renderOutput?.(payload, "exe"))
      .rejects.toThrow("The download request is invalid.");
    await expect(downloadConnector.deliver(payload, {}, {
      idempotencyKey: "test",
      tenantId: "tenant",
      attempt: 1,
    })).rejects.toThrow("cannot be queued as deliveries");
  });
});
