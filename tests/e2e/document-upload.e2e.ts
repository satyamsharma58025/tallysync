import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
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

test("signs in, uploads a document and detects a duplicate", async ({ page, request }) => {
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
  const runId = randomUUID();
  const templateId = randomUUID();
  const connectionId = randomUUID();
  const admin = postgres(process.env.DATABASE_ADMIN_URL, { max: 1 });
  try {
    const [user] = await admin`select id, default_tenant_id from users where email = ${email}`;
    if (!user?.id || !user.default_tenant_id) throw new Error("Smoke-test user has no workspace.");
    const [uploaded] = await admin`select id from documents
      where tenant_id = ${user.default_tenant_id} and name = ${file.name}
      order by created_at desc limit 1`;
    if (!uploaded?.id) throw new Error("Uploaded document was not found in the database.");
    await admin`update documents set status = 'failed' where id = ${uploaded.id}`;
    await expect(page.locator(".document-status")).toHaveText("failed", { timeout: 10_000 });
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
      pagination: { page: 1, pageSize: 1, total: 3, totalPages: 3 },
    });
    const outOfRangePage = await page.context().request.get(
      new URL("/api/documents?page=99&pageSize=1", authenticatedOrigin).toString(),
    );
    expect(await outOfRangePage.json()).toMatchObject({
      pagination: { page: 3, totalPages: 3 },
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
      pagination: { total: 1 },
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

    await admin`insert into connections
      (id, tenant_id, connector_id, name, config, encrypted_secrets)
      values (${connectionId}, ${user.default_tenant_id}, 'download', 'Smoke export',
        '{}'::jsonb, '{}'::jsonb)`;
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
    await page.getByLabel("Template name").fill(`Smoke custom ${runId.slice(0, 8)}`);
    await page.getByLabel("Description").first().fill("Capture a synthetic invoice number and total.");
    await page.locator(".custom-template-fields").getByLabel("Function group").selectOption("finance");
    await page.getByRole("button", { name: "Add field" }).click();
    await page.getByLabel("Field name").nth(1).fill("total");
    await page.getByLabel("Type").nth(1).selectOption("number");
    await page.getByLabel("Description").nth(1).fill("Synthetic amount due.");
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
    expect(JSON.stringify(customTemplate?.json_schema)).toContain('"total"');
  } finally {
    await getConnectionHealthQueue().removeJobScheduler(`connection-health-${connectionId}`);
    await closeConnectionHealthQueue();
    await closeRedisConnection();
    await admin.end();
  }
});
