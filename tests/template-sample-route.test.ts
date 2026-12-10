import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/env", () => ({
  env: { CLAUDE_API_KEY: "test-key", CLAUDE_MODEL: "test-model" },
}));
vi.mock("../src/auth/authorization", () => ({
  AuthorizationError: class AuthorizationError extends Error {
    constructor(readonly status: 401 | 403, message: string) {
      super(message);
    }
  },
  requireRole: vi.fn(async () => ({
    userId: "template-owner",
    tenantId: "tenant-1",
    role: "owner",
  })),
}));
vi.mock("../src/extraction/providers/claude", () => ({
  ClaudeExtractionProvider: class {
    readonly name = "mock";
    readonly model = "mock-model";

    async classify(_document: unknown, template: { key: string }) {
      return {
        templateKey: template.key,
        confidence: 1,
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }

    async extract() {
      return {
        data: { document_number: "SYN-001", total: 42.5 },
        evidence: [{
          path: "total",
          page: 1,
          bbox: [0.2, 0.3, 0.4, 0.35],
          sourceText: "42.50",
          confidence: 0.96,
        }],
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    }

    async selfCheck(_document: unknown, _template: unknown, result: unknown) {
      return result;
    }
  },
}));

import { POST } from "../src/app/api/templates/test-samples/route";

const template = {
  title: "Supplier invoice",
  description: "Capture invoice totals and dates.",
  functionGroup: "finance",
  fields: [
    { key: "document_number", type: "string", description: "Invoice number.", required: true },
    { key: "total", type: "number", description: "Amount due.", required: true },
  ],
};

async function sampleFile() {
  const document = await PDFDocument.create();
  document.addPage().drawText("Invoice SYN-001 total 42.50");
  return new File([Buffer.from(await document.save())], "sample.pdf", {
    type: "application/pdf",
  });
}

describe("custom template sample extraction route", () => {
  it("extracts a sniffed sample document and returns field evidence", async () => {
    const form = new FormData();
    form.set("template", JSON.stringify(template));
    form.append("files", await sampleFile());
    const response = await POST(new Request("http://localhost/api/templates/test-samples", {
      method: "POST",
      body: form,
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as {
      results: Array<{
        name: string;
        sourceHash: string;
        sourceText: string;
        data: unknown;
        fields: Array<Record<string, unknown>>;
        pageCount: number;
      }>;
    };
    expect(body.results[0]).toMatchObject({
      name: "sample.pdf",
      sourceHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourceText: "42.50",
      data: { document_number: "SYN-001", total: 42.5 },
      pageCount: 1,
    });
    expect(body.results[0]?.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: "total",
        value: 42.5,
        page: 1,
        bbox: expect.any(Array),
        sourceText: "42.50",
      }),
    ]));
  });

  it("rejects more than three sample files before running extraction", async () => {
    const form = new FormData();
    form.set("template", JSON.stringify(template));
    const validFile = await sampleFile();
    for (let index = 0; index < 4; index += 1) form.append("files", validFile);
    const response = await POST(new Request("http://localhost/api/templates/test-samples", {
      method: "POST",
      body: form,
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Upload between one and three sample files." });
  });
});
