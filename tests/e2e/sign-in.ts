import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";

type MailMessage = Record<string, unknown>;

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}

function magicLink(message: MailMessage) {
  const content = strings(message).join("\n")
    .replace(/=\r?\n/g, "")
    .replace(/=([A-F\d]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replaceAll("\\/", "/")
    .replaceAll("&amp;", "&")
    .replaceAll("\\u003d", "=")
    .replaceAll("\\u0026", "&");
  return content.match(/https?:\/\/[^\s"<>]*\/api\/auth\/callback\/nodemailer[^\s"<>]*/)?.[0];
}

export async function signInForE2E(page: Page, request: APIRequestContext) {
  const email = `isolated-${randomUUID()}@example.test`;
  await page.goto("/sign-in");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByRole("status").waitFor();

  let link: string | undefined;
  for (let attempt = 0; attempt < 50 && !link; attempt += 1) {
    const response = await request.get("http://127.0.0.1:8025/api/v2/messages");
    const payload = await response.json() as { items?: MailMessage[] };
    const matching = payload.items?.find((message) => JSON.stringify(message).includes(email));
    link = matching ? magicLink(matching) : undefined;
    if (!link) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!link) throw new Error("MailHog message did not contain a sign-in link.");
  await page.goto(link);
  await page.waitForURL(/\/app(?:\/|$)/);
  return email;
}
