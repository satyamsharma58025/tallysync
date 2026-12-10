import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { templateFormatSchema } from "../src/templates/template-format";

const templates = [
  {
    key: "invoice",
    title: "Supplier invoice",
    description: "Extract supplier, dates, currency, line items and totals from an invoice.",
    functionGroup: "finance",
    fieldHints: {
      "vendor.name": "Name of the organization issuing the invoice.",
      invoice_number: "The invoice identifier printed by the issuer.",
      invoice_date: "Date the invoice was issued, normalized as YYYY-MM-DD.",
      due_date: "Payment due date, normalized as YYYY-MM-DD when present.",
      currency: "Three-letter currency code used for monetary values.",
      line_items: "Repeating list of billed goods or services.",
      subtotal: "Total before tax and other adjustments.",
      tax: "Tax amount shown on the invoice.",
      total: "Final amount due.",
    },
  },
  {
    key: "receipt",
    title: "Receipt",
    description: "Extract merchant, transaction date, items, payment method and totals from a receipt.",
    functionGroup: "finance",
    fieldHints: {
      "merchant.name": "Name of the business that issued the receipt.",
      transaction_date: "Transaction date, normalized as YYYY-MM-DD.",
      currency: "Three-letter currency code used for monetary values.",
      payment_method: "Payment method shown on the receipt, if present.",
      items: "Repeating list of purchased goods or services.",
      subtotal: "Amount before tax, when present.",
      tax: "Tax amount shown on the receipt.",
      total: "Final amount paid.",
    },
  },
  {
    key: "generic-table",
    title: "Generic table",
    description: "Capture a document title, table headers, rows and optional total without assuming a business domain.",
    functionGroup: "general",
    fieldHints: {
      title: "Heading that identifies the table or report.",
      report_date: "Date associated with the report, normalized as YYYY-MM-DD.",
      headers: "Column labels in their displayed order.",
      rows: "Table rows with their visible labels and values.",
      total: "Displayed aggregate total, if present.",
    },
  },
] as const;

async function main() {
  for (const metadata of templates) {
    const root = join(process.cwd(), "templates", metadata.key);
    const [legacyText, sampleText] = await Promise.all([
      readFile(join(root, "v1.json"), "utf8"),
      readFile(join(root, "sample.json"), "utf8"),
    ]);
    const legacy = JSON.parse(legacyText) as {
      schema: Record<string, unknown>;
      rules: unknown[];
    };
    const expectedOutput = JSON.parse(sampleText) as Record<string, unknown>;
    const asset = templateFormatSchema.parse({
      ...metadata,
      version: 1,
      languages: ["en"],
      schema: legacy.schema,
      validationRules: legacy.rules,
      suggestedConnectors: ["download", "webhook", "rest", "email", "google-sheets"],
      mappingPresets: [],
      sampleFile: "sample.json",
      expectedOutput,
      accuracyBadge: { status: "beta", fieldF1: null, source: "snapshot" },
    });
    await writeFile(join(root, "template.json"), `${JSON.stringify(asset, null, 2)}\n`);
  }
}

void main().catch((error: unknown) => {
  console.error("Template asset migration failed.", error);
  process.exitCode = 1;
});
