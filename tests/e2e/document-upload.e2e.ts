import { expect, test } from "@playwright/test";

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
});
