import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import postgres from "postgres";
import { signInForE2E } from "./sign-in";

test("API key uploads, idempotency, presigned completion and result retrieval work independently", async ({ page }) => {
  test.setTimeout(60_000);
  const email = await signInForE2E(page, page.context().request);
  const origin = new URL(page.url()).origin;
  if (!process.env.DATABASE_ADMIN_URL) throw new Error("Admin database connection is unavailable.");
  const admin = postgres(process.env.DATABASE_ADMIN_URL, { max: 1 });
  try {
    await page.goto(new URL("/app/settings", origin).toString());
    await page.getByLabel("Key name").fill("Independent API e2e");
    await page.getByLabel("Read extraction results").check();
    await page.getByRole("button", { name: "Create key" }).click();
    const token = await page.locator(".api-key-once code").textContent();
    if (!token) throw new Error("API key was not shown on creation.");
    expect(token).toMatch(/^ts_live_[A-Za-z0-9_-]{43}$/);

    const [user] = await admin`select id, default_tenant_id from users where email = ${email}`;
    if (!user?.default_tenant_id) throw new Error("Signed-in user has no workspace.");
    const [template] = await admin`select id, version, json_schema, rules from templates
      where tenant_id is null and key = 'invoice' and status = 'active'
      order by version desc limit 1`;
    if (!template?.id) throw new Error("System invoice template is unavailable.");

    const pdf = Buffer.from("%PDF-1.4\n% independent public API test\n%%EOF");
    const idempotencyKey = `public-api-${randomUUID()}`;
    const firstUpload = await page.context().request.post(new URL("/api/v1/documents", origin).toString(), {
      headers: { authorization: `Bearer ${token}`, "idempotency-key": idempotencyKey },
      multipart: { file: { name: "api-e2e.pdf", mimeType: "application/pdf", buffer: pdf } },
    });
    const replay = await page.context().request.post(new URL("/api/v1/documents", origin).toString(), {
      headers: { authorization: `Bearer ${token}`, "idempotency-key": idempotencyKey },
      multipart: { file: { name: "api-e2e.pdf", mimeType: "application/pdf", buffer: pdf } },
    });
    expect(firstUpload.status()).toBe(201);
    expect(await replay.json()).toEqual(await firstUpload.json());
    const uploadResult = await firstUpload.json() as { document: { id: string } };

    const processingUpload = await page.context().request.post(
      new URL("/api/v1/documents", origin).toString(),
      {
        headers: { authorization: `Bearer ${token}` },
        multipart: {
          template: "invoice",
          deliver: "false",
          file: {
            name: "api-processing-e2e.pdf",
            mimeType: "application/pdf",
            buffer: Buffer.from("%PDF-1.4\n% queued API processing test\n%%EOF"),
          },
        },
      },
    );
    expect(processingUpload.status()).toBe(201);
    const processingUploadBody = await processingUpload.json() as {
      document: { id: string };
      processing: { status: string };
    };
    expect(processingUploadBody.processing.status).toBe("queued");
    const processingStatus = await page.context().request.get(
      new URL(`/api/v1/documents/${processingUploadBody.document.id}`, origin).toString(),
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(await processingStatus.json()).toMatchObject({
      document: { processing: { stage: "queued", template: "invoice", deliver: false } },
    });

    const runId = randomUUID();
    await admin`insert into extraction_runs
      (id, tenant_id, document_id, template_id, template_version, provider, model, prompt_version, status)
      values (${runId}, ${user.default_tenant_id}, ${uploadResult.document.id}, ${template.id},
        ${template.version}, 'mock', 'test-model', 'api-e2e', 'approved')`;
    await admin`insert into extracted_fields
      (tenant_id, run_id, path, value, confidence, page, source_text)
      values (${user.default_tenant_id}, ${runId}, 'invoice_number', '"SYNTH-API-1"'::jsonb,
        0.98, 1, 'SYNTH-API-1')`;

    const results = await page.context().request.get(
      new URL(`/api/v1/documents/${uploadResult.document.id}/results`, origin).toString(),
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(results.status()).toBe(200);
    expect(await results.json()).toMatchObject({
      runId,
      fields: [{ path: "invoice_number", value: "SYNTH-API-1" }],
    });
    const csv = await page.context().request.get(
      new URL(`/api/v1/documents/${uploadResult.document.id}/results?format=csv`, origin).toString(),
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(csv.headers()["content-type"]).toContain("text/csv");
    expect(await csv.text()).toContain("SYNTH-API-1");

    const signedFile = Buffer.from("%PDF-1.4\n% presigned upload test\n%%EOF");
    const signedHash = createHash("sha256").update(signedFile).digest("hex");
    const fileMetadata = {
      name: "presigned-api-e2e.pdf",
      contentType: "application/pdf",
      size: signedFile.byteLength,
      sha256: signedHash,
    };
    const uploadUrlResponse = await page.context().request.post(
      new URL("/api/v1/documents/upload-url", origin).toString(),
      {
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        data: fileMetadata,
      },
    );
    expect(uploadUrlResponse.status()).toBe(201);
    const uploadUrl = await uploadUrlResponse.json() as {
      documentId: string;
      uploadUrl: string;
      headers: Record<string, string>;
    };
    const put = await page.context().request.put(uploadUrl.uploadUrl, {
      headers: uploadUrl.headers,
      data: signedFile,
    });
    const signedHeaders = new URL(uploadUrl.uploadUrl).searchParams.get("X-Amz-SignedHeaders");
    expect(
      put.ok(),
      `Presigned upload failed (${put.status()}, signed headers: ${signedHeaders}): ${await put.text()}`,
    ).toBe(true);
    const complete = await page.context().request.post(
      new URL(`/api/v1/documents/${uploadUrl.documentId}/complete`, origin).toString(),
      {
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        data: fileMetadata,
      },
    );
    expect(complete.status(), await complete.text()).toBe(201);

    const openApi = await page.context().request.get(new URL("/api/docs/openapi.json", origin).toString());
    expect((await openApi.json() as { openapi: string }).openapi).toBe("3.1.0");
    const keyList = await page.evaluate(async () => {
      const response = await fetch("/api/api-keys");
      return await response.json() as { keys: Array<Record<string, unknown>> };
    });
    expect(JSON.stringify(keyList)).not.toContain(token);
    expect(keyList.keys.some((key) => key.name === "Independent API e2e" && key.lastUsedAt)).toBe(true);

    const upgradeTemplateId = randomUUID();
    await admin`insert into templates
      (id, tenant_id, key, version, source_template_version, json_schema, rules, status)
      values (${upgradeTemplateId}, ${user.default_tenant_id}, 'invoice', 1, 0,
        ${JSON.stringify(template.json_schema)}::jsonb, ${JSON.stringify(template.rules)}::jsonb, 'active')`;
    const upgradeActions: string[] = [];
    await page.route(
      new URL(`/api/templates/${upgradeTemplateId}/upgrade`, origin).toString(),
      async (route) => {
        const requestBody = route.request().postDataJSON() as { action: string };
        upgradeActions.push(requestBody.action);
        const report = {
          before: { f1: 0.91 },
          after: { f1: 0.90 },
          breaking: true,
          changes: [{ details: "invoice.total changed type.", breaking: true }],
          affectedMappings: [{ connection: "Test destination", affectedPaths: ["total"] }],
        };
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(requestBody.action === "preview"
            ? { ...report, allowed: true, previewId: randomUUID() }
            : { ...report, template: { version: 2 } }),
        });
      },
    );
    await page.goto(new URL("/app/templates", origin).toString());
    await page.getByRole("button", { name: "Review upgrade" }).click();
    const upgradeReview = page.getByRole("region", { name: "Upgrade review for invoice" });
    await expect(upgradeReview).toContainText("Synthetic F1: 91.0% → 90.0%.");
    await expect(upgradeReview).toContainText("Test destination: total");
    await upgradeReview.getByRole("button", { name: "Confirm upgrade" }).click();
    await expect(page.getByRole("status")).toContainText("Upgraded to workspace v2");
    expect(upgradeActions).toEqual(["preview", "apply"]);
  } finally {
    await admin.end();
  }
});
