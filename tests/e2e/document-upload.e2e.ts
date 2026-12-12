import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { strToU8, zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import { createInboundEmailSignature } from "../../src/ingestion/email-security";
import { getConnectionHealthQueue, closeConnectionHealthQueue } from "../../src/queue/connection-health";
import { closeRedisConnection } from "../../src/queue/connection";

type MailMessage = {
  Content?: unknown;
};

function collectText(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(collectText);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(collectText);
  return [];
}

function extractMagicLink(message: MailMessage) {
  const content = collectText(message).join("\n")
    .replace(/=\r?\n/g, "")
    .replace(/=([A-F\d]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replaceAll("\\/", "/")
    .replaceAll("&amp;", "&")
    .replaceAll("\\u003d", "=")
    .replaceAll("\\u0026", "&");
  return content.match(/https?:\/\/[^\s"<>]*\/api\/auth\/callback\/nodemailer[^\s"<>]*/)?.[0];
}

function startTestWorker() {
  const child = spawn(process.execPath, [
    "--conditions=react-server",
    "--import=tsx",
    "worker/index.ts",
  ], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const ready = new Promise<void>((resolve, reject) => {
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Worker readiness timed out. ${output}`));
    }, 20_000);
    const onOutput = (chunk: Buffer) => {
      output += chunk.toString();
      if (!output.includes("Connector delivery worker is ready.") || settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve();
    };
    child.stdout.on("data", onOutput);
    child.stderr.on("data", onOutput);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error(`Worker exited before readiness with code ${code}. ${output}`));
    });
  });
  return { child, ready };
}

async function stopTestWorker(child: ReturnType<typeof startTestWorker>["child"]) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGTERM");
  await Promise.race([
    exited,
    new Promise<void>((resolve) => setTimeout(resolve, 10_000)),
  ]);
}

test("signs in, uploads a document and detects a duplicate", async ({ page, request }) => {
  test.setTimeout(90_000);
  const email = `smoke-${Date.now()}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("Check your inbox");

  let magicLink: string | undefined;
  await expect.poll(async () => {
    const response = await request.get("http://127.0.0.1:8025/api/v2/messages");
    const payload = await response.json() as { items?: MailMessage[] };
    const message = payload.items?.find((item) => JSON.stringify(item).includes(email));
    magicLink = message ? extractMagicLink(message) : undefined;
    return Boolean(magicLink);
  }, { timeout: 20_000, intervals: [250, 500, 1000] }).toBe(true);

  if (!magicLink) throw new Error("MailHog message did not contain a sign-in link.");
  await page.goto(magicLink);
  await expect(page).toHaveURL(/\/app(?:\/|$)/);
  const authenticatedOrigin = new URL(page.url()).origin;

  const file = {
    name: "smoke-test.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(`%PDF-1.4\n% synthetic smoke test ${Date.now()}\n%%EOF`),
  };
  const fileInput = page.locator("#document-file-input");
  await fileInput.setInputFiles(file);
  await expect(page.getByRole("link", { name: "Download smoke-test.pdf" })).toBeVisible();

  const healthResponse = await request.get("/api/health");
  expect(healthResponse.status()).toBe(200);
  expect(await healthResponse.json()).toMatchObject({
    checks: { database: true, redis: true, storage: true },
  });

  await fileInput.setInputFiles(file);
  await expect(page.getByText("Duplicate already in workspace").last()).toBeVisible();
  await expect(page.locator(".document-list li")).toHaveCount(1);
  await expect(page.locator(".document-status")).toHaveText("uploaded");

  if (!process.env.DATABASE_ADMIN_URL) throw new Error("Admin database connection is unavailable.");
  const splitPdf = await PDFDocument.create();
  const splitPages = [
    ["INVOICE", "Invoice No: SYN-001", "Page 1 of 2"],
    ["Line items continue", "Page 2 of 2"],
    ["END OF DOCUMENT"],
    ["RECEIPT", "Merchant: Synthetic Market", "Page 1 of 1"],
  ];
  for (const lines of splitPages) {
    const pdfPage = splitPdf.addPage();
    lines.forEach((line, index) => pdfPage.drawText(line, { x: 40, y: 740 - index * 24 }));
  }
  const splitFileName = "split-bundle.pdf";
  await fileInput.setInputFiles({
    name: splitFileName,
    mimeType: "application/pdf",
    buffer: Buffer.from(await splitPdf.save()),
  });
  await expect(page.getByRole("link", { name: `Download ${splitFileName}` })).toBeVisible();
  const documentListResponse = await page.context().request.get(
    new URL("/api/documents", authenticatedOrigin).toString(),
  );
  const documentList = await documentListResponse.json() as { documents: Array<Record<string, unknown>> };
  expect(documentList.documents.find((document) => document.name === splitFileName)).toMatchObject({
    contentType: "application/pdf",
    parentDocumentId: null,
    hasChildren: false,
  });
  const splitParentRow = page.locator(".document-list li").filter({ hasText: splitFileName });
  await splitParentRow.getByRole("button", { name: "Split PDF" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".pdf-page-thumbnail")).toHaveCount(4);
  await page.getByRole("button", { name: "Propose boundaries" }).click();
  await expect(page.getByText("Child 1: pages 1–3")).toBeVisible();
  await expect(page.getByText("Child 2: pages 4–4")).toBeVisible();
  const boundary = page.getByLabel("Boundary after page 3");
  await boundary.scrollIntoViewIfNeeded();
  const boundaryBox = await boundary.boundingBox();
  if (!boundaryBox) throw new Error("Split boundary slider is not visible.");
  await page.mouse.move(boundaryBox.x + boundaryBox.width - boundaryBox.height / 2, boundaryBox.y + boundaryBox.height / 2, { steps: 5 });
  await page.mouse.down();
  await page.mouse.move(boundaryBox.x + boundaryBox.width * 0.5, boundaryBox.y + boundaryBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator(".pdf-proposed-range strong").first()).toHaveText("Child 1: pages 1–2");
  await expect(page.getByText("Child 2: pages 3–4")).toBeVisible();
  const movedBoundary = page.getByLabel("Boundary after page 2");
  await expect(movedBoundary).toHaveValue("2");
  await movedBoundary.press("ArrowRight");
  await expect(page.locator(".pdf-proposed-range strong").first()).toHaveText("Child 1: pages 1–3");
  await page.getByLabel("Boundary after page 3").press("ArrowLeft");
  await expect(page.locator(".pdf-proposed-range strong").first()).toHaveText("Child 1: pages 1–2");
  await page.getByRole("button", { name: "Approve all & split" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("link", {
    name: `Download ${splitFileName} (pages 1-2)`,
  })).toBeVisible();

  const runId = randomUUID();
  const templateId = randomUUID();
  let connectionId = "";
  let emailConnectionId = "";
  let testWorker: ReturnType<typeof startTestWorker>["child"] | undefined;
  const admin = postgres(process.env.DATABASE_ADMIN_URL, { max: 1 });
  try {
    const [user] = await admin`select id, default_tenant_id from users where email = ${email}`;
    if (!user?.id || !user.default_tenant_id) throw new Error("Smoke-test user has no workspace.");
    const [uploaded] = await admin`select id from documents
      where tenant_id = ${user.default_tenant_id} and name = ${file.name}
      order by created_at desc limit 1`;
    if (!uploaded?.id) throw new Error("Uploaded document was not found in the database.");
    const [splitParent] = await admin`select id from documents
      where tenant_id = ${user.default_tenant_id} and name = ${splitFileName}`;
    if (!splitParent?.id) throw new Error("Split parent PDF was not found in the database.");
    const splitChildren = await admin`select parent_document_id, page_start, page_end, metadata
      from documents where parent_document_id = ${splitParent.id} order by page_start`;
    expect(splitChildren).toHaveLength(2);
    expect(splitChildren.map((child) => [child.page_start, child.page_end])).toEqual([[1, 2], [3, 4]]);
    await admin`update documents set status = 'failed' where id = ${uploaded.id}`;
    const smokeDocumentRow = page.locator(".document-list li").filter({ hasText: file.name });
    await expect(smokeDocumentRow.locator(".document-status")).toHaveText("failed", { timeout: 10_000 });
    await page.getByRole("combobox", { name: "Status" }).selectOption("failed");
    await expect(page.locator(".document-list li")).toHaveCount(1);

    await admin`insert into templates (id, tenant_id, key, version, json_schema, rules, status)
      values (${templateId}, ${user.default_tenant_id}, ${`smoke-${runId}`}, 1,
        ${JSON.stringify({ type: "object", properties: { total: { type: "number" } } })}::jsonb,
        '[]'::jsonb, 'active')`;
    await admin`insert into extraction_runs
      (id, tenant_id, document_id, template_id, template_version, provider, model, prompt_version, status)
      values (${runId}, ${user.default_tenant_id}, ${uploaded.id}, ${templateId}, 1,
        'mock', 'claude-sonnet-4-6', 'e2e', 'needs_review')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence, page, bbox, source_text)
      values (${user.default_tenant_id}, ${runId}, 'total', '10'::jsonb, 0.3, 1,
        '[0.5,0.5,0.7,0.55]'::jsonb, '10.00')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence)
      values (${user.default_tenant_id}, ${runId}, 'vendor.name',
        ${JSON.stringify('=HYPERLINK("https://example.test","open")')}::jsonb, 0.8)`;
    const olderDocuments = [
      { id: randomUUID(), name: "older-failed.pdf", status: "failed", sha256: "a".repeat(64), createdAt: new Date(Date.now() - 172_800_000).toISOString() },
      { id: randomUUID(), name: "older-uploaded.pdf", status: "uploaded", sha256: "b".repeat(64), createdAt: new Date(Date.now() - 86_400_000).toISOString() },
    ];
    for (const older of olderDocuments) {
      await admin`insert into documents
        (id, tenant_id, name, status, storage_key, sha256, metadata, created_at)
        values (${older.id}, ${user.default_tenant_id}, ${older.name}, ${older.status},
          ${`${user.default_tenant_id}/${older.id}`}, ${older.sha256}, '{}'::jsonb, ${older.createdAt})`;
    }
    await admin`update documents set status = 'needs_review' where id = ${uploaded.id}`;

    const firstPage = await page.context().request.get(
      new URL("/api/documents?page=1&pageSize=1", authenticatedOrigin).toString(),
    );
    expect(firstPage.status()).toBe(200);
    expect(await firstPage.json()).toMatchObject({
      pagination: { page: 1, pageSize: 1, total: 6, totalPages: 6 },
    });
    const outOfRangePage = await page.context().request.get(
      new URL("/api/documents?page=99&pageSize=1", authenticatedOrigin).toString(),
    );
    expect(await outOfRangePage.json()).toMatchObject({
      pagination: { page: 6, totalPages: 6 },
    });
    const templateFiltered = await page.context().request.get(
      new URL(`/api/documents?templateId=${templateId}`, authenticatedOrigin).toString(),
    );
    expect(await templateFiltered.json()).toMatchObject({
      pagination: { total: 1 },
    });
    const date = new Date().toISOString().slice(0, 10);
    const dateFiltered = await page.context().request.get(
      new URL(`/api/documents?from=${date}&to=${date}`, authenticatedOrigin).toString(),
    );
    expect(await dateFiltered.json()).toMatchObject({
      pagination: { total: 4 },
    });
    const invalidDateRange = await page.context().request.get(
      new URL("/api/documents?from=2026-02-01&to=2026-01-01", authenticatedOrigin).toString(),
    );
    expect(invalidDateRange.status()).toBe(400);

    const exportUrl = new URL(`/api/extractions/${runId}/export?format=json`, authenticatedOrigin);
    const pendingExport = await page.context().request.get(exportUrl.toString());
    expect(pendingExport.status()).toBe(404);

    await page.goto(new URL(`/app/review/${runId}`, authenticatedOrigin).toString());
    await expect(page.getByRole("heading", { name: file.name })).toBeVisible();
    await expect(page.getByText("30% confidence")).toBeVisible();
    await page.getByLabel("total").fill("9.5");
    await page.getByRole("button", { name: /Approve/ }).click();
    await expect(page.getByRole("status")).toContainText("Approved with 1 field correction");
    await expect(page.getByRole("link", { name: "Export as JSON" })).toBeVisible();

    const jsonExport = await page.context().request.get(exportUrl.toString());
    expect(jsonExport.status()).toBe(200);
    expect(await jsonExport.json()).toMatchObject({
      document: file.name,
      template: { version: 1 },
      data: {
        total: 9.5,
        vendor: { name: '=HYPERLINK("https://example.test","open")' },
      },
    });

    const csvExport = await page.context().request.get(
      new URL(`/api/extractions/${runId}/export?format=csv`, authenticatedOrigin).toString(),
    );
    expect(csvExport.status()).toBe(200);
    const csvText = await csvExport.text();
    expect(csvText).toContain('"total","9.5"');
    expect(csvText).toContain(`"'=HYPERLINK(""https://example.test"",""open"")"`);

    const xlsxExport = await page.context().request.get(
      new URL(`/api/extractions/${runId}/export?format=xlsx`, authenticatedOrigin).toString(),
    );
    expect(xlsxExport.status()).toBe(200);
    expect(xlsxExport.headers()["content-type"]).toContain("spreadsheetml.sheet");
    expect((await xlsxExport.body()).subarray(0, 2).toString()).toBe("PK");

    const [persisted] = await admin`select runs.status as run_status,
      documents.status as document_status, fields.value as corrected_value,
      reviews.corrections as review_corrections, audit.payload as audit_payload
      from extraction_runs runs
      join documents on documents.id = runs.document_id
      join extracted_fields fields on fields.run_id = runs.id and fields.path = 'total'
      join reviews on reviews.run_id = runs.id
      join audit_events audit on audit.entity_id = runs.id::text
      where runs.id = ${runId} and audit.action = 'review.approved'`;
    expect(persisted).toMatchObject({
      run_status: "approved",
      document_status: "approved",
      corrected_value: 9.5,
    });
    expect(JSON.stringify(persisted?.review_corrections)).toContain('"path":"total"');
    expect(JSON.stringify(persisted?.audit_payload)).toContain('"to":9.5');

    await page.goto(new URL("/app/integrations", authenticatedOrigin).toString());
    await page.getByLabel("Connector").selectOption("download");
    await page.getByLabel("Connection name").fill("Smoke export");
    await page.getByLabel("Configuration JSON").fill("{}");
    await page.getByRole("button", { name: "Create destination" }).click();
    await expect(page.getByRole("status")).toContainText("Destination created");
    const [createdConnection] = await admin`select id from connections
      where tenant_id = ${user.default_tenant_id} and name = 'Smoke export'
      order by created_at desc limit 1`;
    if (!createdConnection?.id) throw new Error("Created connection was not found.");
    connectionId = createdConnection.id;
    const signingSecret = `synthetic-signing-secret-${runId}`;
    await page.getByLabel("Connector").selectOption("webhook");
    await page.getByLabel("Connection name").fill("Smoke webhook");
    await page.getByLabel("Configuration JSON").fill(JSON.stringify({
      url: "https://destination.example.test/hook",
      signingSecret,
    }));
    await page.getByRole("button", { name: "Create destination" }).click();
    await expect(page.getByRole("status")).toContainText("Destination created");
    const [protectedConnection] = await admin`select id, config, encrypted_secrets from connections
      where tenant_id = ${user.default_tenant_id} and name = 'Smoke webhook'
      order by created_at desc limit 1`;
    if (!protectedConnection?.id) throw new Error("Created webhook connection was not found.");
    expect(protectedConnection?.config).toMatchObject({
      url: "https://destination.example.test/hook",
      bodyFormat: "json",
    });
    expect(JSON.stringify(protectedConnection?.encrypted_secrets)).not.toContain(signingSecret);
    expect(JSON.stringify(protectedConnection?.encrypted_secrets)).toContain('"signingSecret"');
    const rotatedSigningSecret = `rotated-signing-secret-${runId}`;
    const rotationResponse = await page.context().request.post(
      new URL(`/api/connections/${protectedConnection.id}/secrets/rotate`, authenticatedOrigin).toString(),
      { data: { secrets: { signingSecret: rotatedSigningSecret } } },
    );
    expect(rotationResponse.status()).toBe(200);
    expect(await rotationResponse.json()).toEqual({
      rotated: true,
      fields: ["signingSecret"],
    });
    const [rotatedConnection] = await admin`select encrypted_secrets from connections
      where id = ${protectedConnection.id} and tenant_id = ${user.default_tenant_id}`;
    expect(JSON.stringify(rotatedConnection?.encrypted_secrets)).not.toContain(rotatedSigningSecret);
    expect(rotatedConnection?.encrypted_secrets).not.toEqual(protectedConnection.encrypted_secrets);
    await page.getByLabel("Connector").selectOption("email");
    await page.getByLabel("Connection name").fill("Smoke email");
    await page.getByLabel("Configuration JSON").fill(JSON.stringify({
      host: "127.0.0.1",
      port: 1026,
      from: "no-reply@example.test",
      recipients: ["recipient@example.test"],
      subjectTemplate: "{{fields.subject}}",
      textTemplate: "{{fields.text}}",
    }));
    await page.getByRole("button", { name: "Create destination" }).click();
    await expect(page.getByRole("status")).toContainText("Destination created");
    const [emailConnection] = await admin`select id from connections
      where tenant_id = ${user.default_tenant_id} and name = 'Smoke email'
      order by created_at desc limit 1`;
    if (!emailConnection?.id) throw new Error("Created email connection was not found.");
    emailConnectionId = emailConnection.id;

    await page.goto(new URL(`/app/integrations/${connectionId}/mapping?templateId=${templateId}`, authenticatedOrigin).toString());
    await page.getByRole("button", { name: "Test connection" }).click();
    await expect(page.getByRole("status")).toContainText("A health check is scheduled every six hours");
    const [health] = await admin`select last_tested_at, status from connections where id = ${connectionId}`;
    expect(health?.last_tested_at).toBeTruthy();
    expect(health?.status).toBe("active");
    await page.goto(new URL("/app/audit", authenticatedOrigin).toString());
    await expect(page.getByText("Connection health check passed")).toBeVisible();

    await page.goto(new URL("/app/templates", authenticatedOrigin).toString());
    await expect(page.getByRole("heading", { name: "Template gallery" })).toBeVisible();
    await page.getByLabel("Function group").selectOption("finance");
    await expect(page.getByRole("heading", { name: "Supplier invoice" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Generic table" })).toHaveCount(0);
    await page.getByRole("button", { name: "Use this template" }).first().click();
    await expect(page.getByRole("status")).toContainText("is now available in this workspace");
    await page.getByRole("button", { name: "Duplicate to customise" }).first().click();
    await expect(page.getByRole("status")).toContainText("private draft (v2)");
    await expect(page.getByRole("heading", { name: "Workspace templates" })).toBeVisible();
    await page.getByRole("link", { name: "Create template" }).click();
    await page.getByLabel("Description").first().fill("Capture a synthetic invoice number and total.");
    await page.route("**/api/templates/propose", async (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        title: `Smoke custom ${runId.slice(0, 8)}`,
        description: "Capture a synthetic invoice number and total.",
        functionGroup: "finance",
        fields: [
          { key: "document_number", type: "string", description: "Invoice number.", required: true },
          { key: "total", type: "number", description: "Synthetic amount due.", required: true },
        ],
      }),
    }));
    await page.getByRole("button", { name: "Propose schema with AI" }).click();
    await expect(page.getByRole("status")).toContainText("AI proposal ready");
    await page.unroute("**/api/templates/propose");
    await page.getByRole("button", { name: "Add field" }).click();
    await page.getByLabel("Field name").nth(2).fill("line_items");
    await page.getByLabel("Type").nth(2).selectOption("table");
    await page.getByLabel("Field name").nth(3).fill("description");
    await page.getByRole("button", { name: "Add nested field" }).click();
    await page.getByLabel("Field name").nth(4).fill("quantity");
    await page.getByLabel("Type").nth(4).selectOption("integer");
    await page.route("**/api/templates/test-samples", async (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        results: [{
          name: "sample-invoice.pdf",
          sourceHash: "a".repeat(64),
          sourceText: "Invoice SYN-001 total 42.50",
          data: { document_number: "SYN-001", total: 42.5 },
          fields: [{
            path: "total",
            value: 42.5,
            confidence: 0.96,
            page: 1,
            bbox: [0.2, 0.3, 0.4, 0.35],
            sourceText: "42.50",
          }],
          issues: [],
          pageCount: 1,
        }],
      }),
    }));
    await page.getByLabel("Sample documents").setInputFiles({
      name: "sample-invoice.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% synthetic template sample\n%%EOF"),
    });
    await page.getByRole("button", { name: "Extract sample documents" }).click();
    await expect(page.getByRole("status")).toContainText("Tested 1 sample document");
    await expect(page.getByText("Field evidence and page coordinates")).toBeVisible();
    await page.getByLabel("Corrected extraction for sample-invoice.pdf")
      .fill('{\n  "document_number": "SYN-001",\n  "total": 43.5\n}');
    await page.getByLabel("Save this reviewed result as a future extraction example").check();
    await page.unroute("**/api/templates/test-samples");
    await page.getByLabel("Sample JSON").fill('{\n  "document_number": "SYN-001",\n  "total": 42.5\n}');
    await page.getByRole("button", { name: "Validate sample" }).click();
    await expect(page.getByRole("status")).toContainText("Sample matches");
    await page.getByRole("button", { name: "Save private template" }).click();
    await expect(page.getByRole("heading", {
      name: `smoke-custom-${runId.slice(0, 8)}`,
    })).toBeVisible();
    const [customTemplate] = await admin`select key, version, status, json_schema
      from templates where tenant_id = ${user.default_tenant_id}
        and key = ${`smoke-custom-${runId.slice(0, 8)}`} order by version desc limit 1`;
    expect(customTemplate).toMatchObject({ version: 1, status: "draft" });
    expect(customTemplate?.json_schema).toMatchObject({
      properties: {
        line_items: {
          type: "array",
          items: {
            properties: {
              description: { type: "string" },
              quantity: { type: "integer" },
            },
          },
        },
      },
    });
    const [savedExample] = await admin`select source_text, expected_output
      from template_examples where template_id = (
        select id from templates where tenant_id = ${user.default_tenant_id}
          and key = ${`smoke-custom-${runId.slice(0, 8)}`} and version = 1
      )`;
    expect(savedExample).toMatchObject({
      source_text: "Invoice SYN-001 total 42.50",
      expected_output: { document_number: "SYN-001", total: 43.5 },
    });

    await page.goto(new URL("/app/templates", authenticatedOrigin).toString());
    const customTemplateCard = page.locator(".template-card").filter({
      hasText: customTemplate.key,
    });
    const downloadReady = page.waitForEvent("download");
    await customTemplateCard.getByRole("button", { name: "Export JSON" }).click();
    const download = await downloadReady;
    const downloadPath = await download.path();
    if (!downloadPath) throw new Error("Template export did not create a downloadable file.");
    await page.getByLabel("Import custom template JSON").setInputFiles({
      name: download.suggestedFilename(),
      mimeType: "application/json",
      buffer: await readFile(downloadPath),
    });
    await expect(page.getByRole("status")).toContainText("imported as a private draft");
    const [importedTemplate] = await admin`select version, status from templates
      where tenant_id = ${user.default_tenant_id} and key = ${customTemplate.key}
      order by version desc limit 1`;
    expect(importedTemplate).toMatchObject({ version: 2, status: "draft" });

    await page.goto(new URL(`/app/integrations/${emailConnectionId}/mapping?templateId=${templateId}`, authenticatedOrigin).toString());
    await page.getByRole("button", { name: "total", exact: true }).click();
    await page.getByRole("button", { name: /^subject/ }).click();
    await page.getByRole("button", { name: "total", exact: true }).click();
    await page.getByRole("button", { name: /^text/ }).click();
    await page.getByLabel("Transform type for subject").selectOption("numberFormat");
    await page.getByLabel("Transform type for text").selectOption("numberFormat");
    await page.getByRole("button", { name: "Save as new version" }).click();
    await expect(page.getByText("Saved draft v1")).toBeVisible();
    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Activate", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Mapping v1 is now active");
    await page.getByRole("button", { name: "Preview last 5 approved runs" }).click();
    await page.getByRole("button", { name: "Dry run destination request" }).click();
    await expect(page.getByText("Request preview (not sent)")).toBeVisible();

    const deliveryDocumentId = randomUUID();
    const deliveryRunId = randomUUID();
    await admin`insert into documents
      (id, tenant_id, name, status, storage_key, sha256, metadata)
      values (${deliveryDocumentId}, ${user.default_tenant_id}, 'delivery-trigger.pdf', 'needs_review',
        ${`${user.default_tenant_id}/${deliveryDocumentId}`}, ${runId.replaceAll("-", "").padEnd(64, "0")},
        '{"contentType":"application/pdf"}'::jsonb)`;
    await admin`insert into extraction_runs
      (id, tenant_id, document_id, template_id, template_version, provider, model, prompt_version, status)
      values (${deliveryRunId}, ${user.default_tenant_id}, ${deliveryDocumentId}, ${templateId}, 1,
        'mock', 'claude-sonnet-4-6', 'e2e-delivery', 'needs_review')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence)
      values (${user.default_tenant_id}, ${deliveryRunId}, 'total', '22.5'::jsonb, 0.95)`;
    const worker = startTestWorker();
    testWorker = worker.child;
    await worker.ready;
    await page.goto(new URL(`/app/review/${deliveryRunId}`, authenticatedOrigin).toString());
    await page.getByRole("button", { name: /Approve/ }).click();
    await expect(page.getByRole("status")).toContainText("Approved");
    await expect.poll(async () => {
      const [delivery] = await admin`select status from deliveries
        where tenant_id = ${user.default_tenant_id} and run_id = ${deliveryRunId}
        order by created_at desc limit 1`;
      return delivery?.status;
    }, { timeout: 20_000, intervals: [100, 250, 500] }).toBe("failed");
    await admin`update connections set config = jsonb_set(config, '{port}', '1025'::jsonb)
      where id = ${emailConnectionId} and tenant_id = ${user.default_tenant_id}`;
    await expect.poll(async () => {
      const [delivery] = await admin`select status, attempts from deliveries
        where tenant_id = ${user.default_tenant_id} and run_id = ${deliveryRunId}
        order by created_at desc limit 1`;
      return delivery?.status;
    }, { timeout: 20_000, intervals: [100, 250, 500] }).toBe("delivered");
    const [retriedDelivery] = await admin`select attempts from deliveries
      where tenant_id = ${user.default_tenant_id} and run_id = ${deliveryRunId}
      order by created_at desc limit 1`;
    expect(retriedDelivery?.attempts).toBeGreaterThanOrEqual(2);
    const mailhogResponse = await request.get("http://127.0.0.1:8025/api/v2/messages");
    expect(mailhogResponse.ok()).toBe(true);
    expect(JSON.stringify(await mailhogResponse.json())).toContain("recipient@example.test");

    const [activeEmailMapping] = await admin`select id from mappings
      where tenant_id = ${user.default_tenant_id}
        and connection_id = ${emailConnectionId}
        and template_id = ${templateId}
        and status = 'active' limit 1`;
    if (!activeEmailMapping?.id) throw new Error("Active email mapping was not found.");
    await admin`update mappings set rules = ${JSON.stringify([{
      sourcePath: "total",
      destinationPath: "subject",
      transform: { type: "expression", expression: "process.exit()" },
    }])}::jsonb where id = ${activeEmailMapping.id}`;
    const deadDocumentId = randomUUID();
    const deadRunId = randomUUID();
    await admin`insert into documents
      (id, tenant_id, name, status, storage_key, sha256, metadata)
      values (${deadDocumentId}, ${user.default_tenant_id}, 'dead-delivery.pdf', 'needs_review',
        ${`${user.default_tenant_id}/${deadDocumentId}`}, ${deadRunId.replaceAll("-", "").padEnd(64, "0")},
        '{"contentType":"application/pdf"}'::jsonb)`;
    await admin`insert into extraction_runs
      (id, tenant_id, document_id, template_id, template_version, provider, model, prompt_version, status)
      values (${deadRunId}, ${user.default_tenant_id}, ${deadDocumentId}, ${templateId}, 1,
        'mock', 'claude-sonnet-4-6', 'e2e-dead-delivery', 'needs_review')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence)
      values (${user.default_tenant_id}, ${deadRunId}, 'total', '22.5'::jsonb, 0.95)`;
    await page.goto(new URL(`/app/review/${deadRunId}`, authenticatedOrigin).toString());
    await page.getByRole("button", { name: /Approve/ }).click();
    await expect(page.getByRole("status")).toContainText("Approved");
    await expect.poll(async () => {
      const [delivery] = await admin`select status from deliveries
        where tenant_id = ${user.default_tenant_id} and run_id = ${deadRunId}
        order by created_at desc limit 1`;
      return delivery?.status;
    }, { timeout: 20_000, intervals: [100, 250, 500] }).toBe("dead");
    await expect.poll(async () => {
      const response = await request.get("http://127.0.0.1:8025/api/v2/messages");
      return JSON.stringify(await response.json()).includes("A delivery needs attention");
    }, { timeout: 10_000, intervals: [250, 500] }).toBe(true);

    await page.goto(new URL("/app/deliveries", authenticatedOrigin).toString());
    await expect(page.getByRole("button", { name: /Smoke email.*dead/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /Smoke email.*delivered/ })).toBeVisible();

    await page.goto(new URL("/app/documents", authenticatedOrigin).toString());
    await page.getByRole("button", { name: "Upload ZIP" }).click();
    await page.locator('input[accept=".zip,application/zip"]').setInputFiles({
      name: "bulk-smoke.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zipSync({
        "bundle/valid.csv": strToU8("vendor,total\nSynthetic Vendor,12.50"),
        "bundle/unsupported.exe": strToU8("not an accepted document"),
      })),
    });
    const bulkResults = page.getByRole("region", { name: "ZIP upload results" });
    await expect(bulkResults).toContainText("1 uploaded · 0 duplicates · 1 failed");
    await expect(bulkResults).toContainText("bundle/valid.csv · uploaded");
    await expect(bulkResults).toContainText("bundle/unsupported.exe · failed");
    await bulkResults.getByRole("button", { name: "Retry" }).click();
    await expect(bulkResults).toContainText("0 uploaded · 0 duplicates · 1 failed");

    await page.goto(new URL("/app/settings", authenticatedOrigin).toString());
    await page.getByLabel("Key name").fill("Playwright upload key");
    await page.getByLabel("Read extraction results").check();
    await page.getByRole("button", { name: "Create key" }).click();
    const keyCode = page.locator(".api-key-once code");
    await expect(keyCode).toBeVisible();
    const apiToken = await keyCode.textContent();
    if (!apiToken) throw new Error("API key creation did not display the new token.");
    expect(apiToken).toMatch(/^ts_live_[A-Za-z0-9_-]{43}$/);
    const keyListResponse = await page.evaluate(async () => {
      const response = await fetch("/api/api-keys");
      return { status: response.status, body: await response.json() as { keys?: Array<Record<string, unknown>> } };
    });
    expect(keyListResponse.status).toBe(200);
    const keyList = keyListResponse.body;
    const listedKeys = keyList.keys ?? [];
    expect(JSON.stringify(keyList)).not.toContain(apiToken);
    expect(JSON.stringify(keyList)).not.toContain("tokenHash");

    const publicUpload = await page.context().request.post("/api/v1/documents", {
      headers: { authorization: `Bearer ${apiToken}` },
      multipart: {
        file: {
          name: "api-upload.pdf",
          mimeType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n% synthetic public API upload\n%%EOF"),
        },
      },
    });
    expect(publicUpload.status()).toBe(201);
    const uploadResult = await publicUpload.json() as { document: { id: string; status: string } };
    expect(uploadResult.document.status).toBe("uploaded");
    const idempotentFile = {
      name: "idempotent-api-upload.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% synthetic idempotent upload\n%%EOF"),
    };
    const idempotentHeaders = {
      authorization: `Bearer ${apiToken}`,
      "idempotency-key": `e2e-${randomUUID()}`,
    };
    const firstIdempotentUpload = await page.context().request.post("/api/v1/documents", {
      headers: idempotentHeaders,
      multipart: { file: idempotentFile },
    });
    const repeatedIdempotentUpload = await page.context().request.post("/api/v1/documents", {
      headers: idempotentHeaders,
      multipart: { file: idempotentFile },
    });
    expect(firstIdempotentUpload.status()).toBe(201);
    expect(repeatedIdempotentUpload.status()).toBe(201);
    expect(await repeatedIdempotentUpload.json()).toEqual(await firstIdempotentUpload.json());

    const resultRunId = randomUUID();
    await admin`insert into extraction_runs
      (id, tenant_id, document_id, template_id, template_version, provider, model, prompt_version, status)
      values (${resultRunId}, ${user.default_tenant_id}, ${uploadResult.document.id}, ${templateId}, 1,
        'mock', 'test-model', 'api-e2e', 'approved')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence, page, source_text)
      values (${user.default_tenant_id}, ${resultRunId}, 'invoice_number', '"SYN-API-001"'::jsonb,
        0.97, 1, 'SYN-API-001')`;
    const apiStatus = await page.context().request.get(`/api/v1/documents/${uploadResult.document.id}`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(apiStatus.status()).toBe(200);
    const apiResults = await page.context().request.get(
      `/api/v1/documents/${uploadResult.document.id}/results`,
      { headers: { authorization: `Bearer ${apiToken}` } },
    );
    expect(apiResults.status()).toBe(200);
    expect(await apiResults.json()).toMatchObject({
      documentId: uploadResult.document.id,
      runId: resultRunId,
      fields: [{ path: "invoice_number", value: "SYN-API-001" }],
    });
    const apiCsv = await page.context().request.get(
      `/api/v1/documents/${uploadResult.document.id}/results?format=csv`,
      { headers: { authorization: `Bearer ${apiToken}` } },
    );
    expect(apiCsv.headers()["content-type"]).toContain("text/csv");
    expect(await apiCsv.text()).toContain("SYN-API-001");
    const apiTemplates = await page.context().request.get("/api/v1/templates", {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(apiTemplates.status()).toBe(200);
    const createdKey = listedKeys.find((item) => item.name === "Playwright upload key");
    if (typeof createdKey?.id !== "string") throw new Error("Created API key was not listed.");
    const apiKeyRotationResponse = await page.evaluate(async (id) => {
      const response = await fetch(`/api/api-keys/${id}/rotate`, { method: "POST" });
      return { status: response.status, body: await response.json() as { key: { token: string } } };
    }, createdKey.id);
    expect(apiKeyRotationResponse.status).toBe(200);
    const rotation = apiKeyRotationResponse.body;
    const revokedUse = await page.context().request.get(`/api/v1/documents/${uploadResult.document.id}`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(revokedUse.status()).toBe(401);
    const rotatedUse = await page.context().request.get(`/api/v1/documents/${uploadResult.document.id}`, {
      headers: { authorization: `Bearer ${rotation.key.token}` },
    });
    expect(rotatedUse.status()).toBe(200);
    const newKeyListResponse = await page.evaluate(async () => {
      const response = await fetch("/api/api-keys");
      return { status: response.status, body: await response.json() as { keys?: Array<Record<string, unknown>> } };
    });
    expect(newKeyListResponse.status).toBe(200);
    const newKeyList = newKeyListResponse.body;
    const rotatedKeys = newKeyList.keys ?? [];
    expect(JSON.stringify(newKeyList)).not.toContain(rotation.key.token);
    const rotatedKey = rotatedKeys.find((item) => item.name === "Playwright upload key" && item.revokedAt === null);
    if (typeof rotatedKey?.id !== "string") throw new Error("Rotated API key was not listed.");
    const revoked = await page.evaluate(async (id) => {
      const response = await fetch(`/api/api-keys/${id}`, { method: "PATCH" });
      return response.status;
    }, rotatedKey.id);
    expect(revoked).toBe(200);
    const rotatedRevokedUse = await page.context().request.get(`/api/v1/documents/${uploadResult.document.id}`, {
      headers: { authorization: `Bearer ${rotation.key.token}` },
    });
    expect(rotatedRevokedUse.status()).toBe(401);

    await page.goto(new URL("/app/settings", authenticatedOrigin).toString());
    await page.getByRole("button", { name: "Create intake address" }).click();
    const inboxAddress = await page.getByLabel("Workspace intake address").inputValue();
    await page.getByLabel("Allowed sender addresses").fill("mail-sender@example.test");
    await page.getByRole("button", { name: "Save email settings" }).click();
    await expect(page.getByRole("status")).toContainText("Inbound email settings saved");
    const imapPassword = `local-imap-password-${runId}`;
    await page.getByLabel("Inbound provider").selectOption("imap");
    await page.getByLabel("IMAP hostname").fill("imap.example.test");
    await page.getByLabel("IMAP username").fill("mailbox@example.test");
    await page.getByLabel("IMAP password").fill(imapPassword);
    await page.getByLabel("Accept incoming email").uncheck();
    await page.getByRole("button", { name: "Save email settings" }).click();
    await expect(page.getByText("IMAP polling settings saved. Credentials are encrypted at rest.")).toBeVisible();
    const [storedImapInbox] = await admin`select provider, encrypted_credentials from email_inboxes
      where tenant_id = ${user.default_tenant_id}`;
    expect(storedImapInbox?.provider).toBe("imap");
    expect(JSON.stringify(storedImapInbox?.encrypted_credentials)).not.toContain(imapPassword);
    expect(storedImapInbox?.encrypted_credentials).toHaveProperty("password");
    const inboxSettingsResponse = await page.context().request.get(
      new URL("/api/email/inbox", authenticatedOrigin).toString(),
    );
    expect(JSON.stringify(await inboxSettingsResponse.json())).not.toContain(imapPassword);
    await page.getByLabel("Inbound provider").selectOption("webhook");
    await page.getByLabel("Accept incoming email").check();
    await page.getByRole("button", { name: "Save email settings" }).click();
    await expect(page.getByRole("status")).toContainText("Inbound email settings saved");
    const [webhookInbox] = await admin`select provider, encrypted_credentials from email_inboxes
      where tenant_id = ${user.default_tenant_id}`;
    expect(webhookInbox).toMatchObject({ provider: "webhook", encrypted_credentials: {} });

    const sendSignedEmail = async (messageId: string, sender: string, extraHeaders = "", attachmentText = true) => {
      const boundary = `synthetic-${messageId.replace(/[^a-z0-9]/gi, "")}`;
      const attachmentBody = Buffer.from("%PDF-1.4\nsynthetic email attachment\n%%EOF").toString("base64");
      const raw = [
        `From: ${sender}`,
        `To: ${inboxAddress}`,
        `Message-ID: <${messageId}@example.test>`,
        "MIME-Version: 1.0",
        ...(extraHeaders ? [extraHeaders] : []),
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        "",
        `--${boundary}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Synthetic ingestion test.",
        `--${boundary}`,
        'Content-Type: application/pdf; name="mail-attachment.pdf"',
        'Content-Disposition: attachment; filename="mail-attachment.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        attachmentBody,
        ...(attachmentText ? [
          `--${boundary}`,
          'Content-Type: application/zip; name="rejected.zip"',
          'Content-Disposition: attachment; filename="rejected.zip"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from("PK\u0003\u0004not a valid supported document").toString("base64"),
        ] : []),
        `--${boundary}--`,
        "",
      ].join("\r\n");
      const bytes = Buffer.from(raw);
      const timestamp = String(Math.floor(Date.now() / 1000));
      return page.context().request.post(new URL("/api/email/inbound", authenticatedOrigin).toString(), {
        headers: {
          "content-type": "message/rfc822",
          "x-tallysync-timestamp": timestamp,
          "x-tallysync-signature": createInboundEmailSignature(
            timestamp,
            bytes,
            "local-email-webhook-secret-at-least-32-chars",
          ),
        },
        data: bytes,
      });
    };
    const inboundResponse = await sendSignedEmail("email-api-e2e", "mail-sender@example.test");
    expect(inboundResponse.status()).toBe(202);
    expect(await inboundResponse.json()).toMatchObject({
      accepted: true,
      attachments: [
        { name: "mail-attachment.pdf", status: "uploaded" },
        { name: "rejected.zip", status: "failed" },
      ],
    });
    const spoofedSender = await sendSignedEmail("email-spoof-e2e", "spoofed@example.test", "", false);
    expect(spoofedSender.status()).toBe(202);
    expect(await spoofedSender.json()).toMatchObject({
      accepted: false,
      reason: "sender_not_allowed",
    });
  } finally {
    if (testWorker) await stopTestWorker(testWorker);
    await getConnectionHealthQueue().removeJobScheduler(`connection-health-${connectionId}`);
    await closeConnectionHealthQueue();
    await closeRedisConnection();
    await admin.end();
  }
});
