import { expect, test } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { signInForE2E } from "./sign-in";

test("ZIP upload reports each file and retries failed entries independently", async ({ page }) => {
  test.setTimeout(45_000);
  await signInForE2E(page, page.context().request);
  const origin = new URL(page.url()).origin;
  await page.goto(new URL("/app/documents", origin).toString());
  await page.getByRole("button", { name: "Upload ZIP" }).click();
  await page.locator('input[accept=".zip,application/zip"]').setInputFiles({
    name: "isolated-bulk.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(zipSync({
      "folder/valid.csv": strToU8("vendor,total\nSynthetic Vendor,18.75"),
      "folder/blocked.exe": strToU8("not an allowed document"),
    })),
  });
  const results = page.getByRole("region", { name: "ZIP upload results" });
  await expect(results).toContainText("1 uploaded · 0 duplicates · 1 failed");
  await expect(results).toContainText("folder/valid.csv · uploaded");
  await expect(results).toContainText("folder/blocked.exe · failed");
  await results.getByRole("button", { name: "Retry" }).click();
  await expect(results).toContainText("0 uploaded · 0 duplicates · 1 failed");
});
