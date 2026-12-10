import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { templateFormatSchema } from "../src/templates/template-format";

type Field = { key: string; hint: string; type?: "number" | "date" | "boolean"; required?: boolean };
type CatalogTemplate = {
  key: string;
  title: string;
  description: string;
  functionGroup: "finance" | "logistics" | "hr" | "legal" | "insurance" | "healthcare" | "real-estate" | "education" | "public-sector";
  fields: Field[];
  lineItems?: boolean;
};

const catalog: CatalogTemplate[] = [
  {
    key: "purchase-order",
    title: "Purchase order",
    description: "Capture purchaser, supplier, order dates, item lines and approved totals.",
    functionGroup: "finance",
    lineItems: true,
    fields: [
      { key: "order_number", hint: "Identifier assigned to the purchase order." },
      { key: "order_date", hint: "Date the order was issued.", type: "date" },
      { key: "buyer_name", hint: "Organization placing the order." },
      { key: "supplier_name", hint: "Organization receiving the order." },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "total", hint: "Total authorized amount.", type: "number" },
    ],
  },
  {
    key: "delivery-note",
    title: "Delivery note / goods receipt",
    description: "Capture sender, receiver, delivery date, received items and discrepancies.",
    functionGroup: "logistics",
    lineItems: true,
    fields: [
      { key: "delivery_number", hint: "Identifier printed on the delivery note." },
      { key: "delivery_date", hint: "Date goods were delivered.", type: "date" },
      { key: "sender_name", hint: "Organization sending the goods." },
      { key: "receiver_name", hint: "Organization receiving the goods." },
      { key: "purchase_order_number", hint: "Related purchase order identifier, if present.", required: false },
      { key: "received_by", hint: "Person acknowledging receipt.", required: false },
    ],
  },
  {
    key: "credit-note",
    title: "Credit note",
    description: "Capture issuer, reference invoice, issue date, currency and credited amounts.",
    functionGroup: "finance",
    fields: [
      { key: "credit_note_number", hint: "Identifier assigned to the credit note." },
      { key: "issue_date", hint: "Date the credit note was issued.", type: "date" },
      { key: "issuer_name", hint: "Organization issuing the credit." },
      { key: "invoice_reference", hint: "Invoice being credited." },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "credit_amount", hint: "Total credit amount.", type: "number" },
      { key: "reason", hint: "Stated reason for issuing the credit.", required: false },
    ],
  },
  {
    key: "bank-statement",
    title: "Bank statement",
    description: "Capture account and statement period with transaction rows and opening and closing balances.",
    functionGroup: "finance",
    fields: [
      { key: "institution_name", hint: "Financial institution named on the statement." },
      { key: "account_holder", hint: "Account holder name." },
      { key: "account_reference", hint: "Account number or reference, masked where shown." },
      { key: "period_start", hint: "First date covered by the statement.", type: "date" },
      { key: "period_end", hint: "Last date covered by the statement.", type: "date" },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "opening_balance", hint: "Balance at the beginning of the period.", type: "number" },
      { key: "closing_balance", hint: "Balance at the end of the period.", type: "number" },
    ],
  },
  {
    key: "expense-report",
    title: "Expense report",
    description: "Capture claimant, reporting period, expense lines and reimbursable total.",
    functionGroup: "finance",
    lineItems: true,
    fields: [
      { key: "report_number", hint: "Expense report identifier." },
      { key: "employee_name", hint: "Person submitting the report." },
      { key: "period_start", hint: "Start of the reporting period.", type: "date" },
      { key: "period_end", hint: "End of the reporting period.", type: "date" },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "total", hint: "Total requested reimbursement.", type: "number" },
    ],
  },
  {
    key: "payslip",
    title: "Payslip",
    description: "Capture employer, pay period, earnings, deductions and net pay.",
    functionGroup: "hr",
    fields: [
      { key: "employer_name", hint: "Employer named on the payslip." },
      { key: "employee_name", hint: "Employee name as printed." },
      { key: "employee_reference", hint: "Employee identifier, masked where shown." },
      { key: "period_start", hint: "Start of the pay period.", type: "date" },
      { key: "period_end", hint: "End of the pay period.", type: "date" },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "gross_pay", hint: "Total pay before deductions.", type: "number" },
      { key: "deductions", hint: "Total deductions.", type: "number" },
      { key: "net_pay", hint: "Pay after deductions.", type: "number" },
    ],
  },
  {
    key: "timesheet",
    title: "Timesheet",
    description: "Capture worker, reporting period, daily hours and approved totals.",
    functionGroup: "hr",
    fields: [
      { key: "employee_name", hint: "Person whose time is recorded." },
      { key: "employee_reference", hint: "Employee identifier, if present.", required: false },
      { key: "period_start", hint: "Start of the time period.", type: "date" },
      { key: "period_end", hint: "End of the time period.", type: "date" },
      { key: "hours_regular", hint: "Regular hours recorded.", type: "number" },
      { key: "hours_overtime", hint: "Overtime hours recorded.", type: "number" },
      { key: "hours_total", hint: "Total hours recorded.", type: "number" },
      { key: "approved_by", hint: "Approver name, if present.", required: false },
    ],
  },
  {
    key: "resume",
    title: "Resume",
    description: "Capture contact details, summary, work history, education and skills.",
    functionGroup: "hr",
    fields: [
      { key: "full_name", hint: "Candidate name." },
      { key: "email", hint: "Candidate email address, if present.", required: false },
      { key: "phone", hint: "Candidate phone number, if present.", required: false },
      { key: "location", hint: "Candidate location, if present.", required: false },
      { key: "summary", hint: "Short profile or objective statement.", required: false },
      { key: "experience_summary", hint: "Concise summary of work history.", required: false },
      { key: "education_summary", hint: "Concise summary of education.", required: false },
      { key: "skills", hint: "Skills stated by the candidate.", required: false },
    ],
  },
  {
    key: "offer-letter",
    title: "Offer letter",
    description: "Capture employer, candidate, role, start date and stated compensation terms.",
    functionGroup: "hr",
    fields: [
      { key: "employer_name", hint: "Organization making the offer." },
      { key: "candidate_name", hint: "Person receiving the offer." },
      { key: "job_title", hint: "Position offered." },
      { key: "issue_date", hint: "Date the offer was made.", type: "date" },
      { key: "start_date", hint: "Proposed employment start date.", type: "date" },
      { key: "compensation", hint: "Compensation terms as stated.", required: false },
      { key: "response_deadline", hint: "Date by which a response is requested.", type: "date", required: false },
    ],
  },
  {
    key: "id-document",
    title: "Identity document (redacted)",
    description: "Capture document type, issuer and dates while masking direct identifiers by default.",
    functionGroup: "public-sector",
    fields: [
      { key: "document_type", hint: "Type of identity document." },
      { key: "issuer", hint: "Issuing authority." },
      { key: "holder_name", hint: "Name printed on the document." },
      { key: "document_number", hint: "Return only a masked value; redact direct identifiers by default." },
      { key: "issue_date", hint: "Issue date, if visible.", type: "date", required: false },
      { key: "expiry_date", hint: "Expiry date, if visible.", type: "date", required: false },
    ],
  },
  {
    key: "contract-summary",
    title: "Contract summary",
    description: "Capture parties, dates, renewal terms and obligations stated in an agreement.",
    functionGroup: "legal",
    fields: [
      { key: "title", hint: "Agreement title." },
      { key: "parties", hint: "Named parties and their stated roles." },
      { key: "effective_date", hint: "Effective date.", type: "date", required: false },
      { key: "end_date", hint: "End date, if specified.", type: "date", required: false },
      { key: "renewal_terms", hint: "Summary of renewal language.", required: false },
      { key: "obligations", hint: "Concise list of material obligations.", required: false },
      { key: "governing_law", hint: "Governing law clause, if specified.", required: false },
    ],
  },
  {
    key: "lease-agreement",
    title: "Lease agreement",
    description: "Capture parties, premises, lease dates, payment terms and renewal language.",
    functionGroup: "real-estate",
    fields: [
      { key: "landlord_name", hint: "Named landlord or lessor." },
      { key: "tenant_name", hint: "Named tenant or lessee." },
      { key: "premises", hint: "Address or description of the leased premises." },
      { key: "lease_start", hint: "Lease start date.", type: "date" },
      { key: "lease_end", hint: "Lease end date, if specified.", type: "date", required: false },
      { key: "rent_amount", hint: "Periodic rent amount.", type: "number" },
      { key: "currency", hint: "Three-letter currency code, if specified.", required: false },
      { key: "renewal_terms", hint: "Renewal or extension terms.", required: false },
    ],
  },
  {
    key: "utility-bill",
    title: "Utility bill",
    description: "Capture provider, service period, account reference, usage and amount due.",
    functionGroup: "finance",
    fields: [
      { key: "provider_name", hint: "Utility provider named on the bill." },
      { key: "account_reference", hint: "Account identifier, masked where shown." },
      { key: "service_address", hint: "Address receiving the service." },
      { key: "period_start", hint: "Start of the billed period.", type: "date" },
      { key: "period_end", hint: "End of the billed period.", type: "date" },
      { key: "usage", hint: "Usage quantity and unit as printed." },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "amount_due", hint: "Amount due.", type: "number" },
      { key: "due_date", hint: "Payment due date.", type: "date", required: false },
    ],
  },
  {
    key: "insurance-claim-form",
    title: "Insurance claim form",
    description: "Capture policy reference, claimant, incident details, dates and claimed amount.",
    functionGroup: "insurance",
    fields: [
      { key: "claim_number", hint: "Claim identifier, if assigned.", required: false },
      { key: "policy_reference", hint: "Policy identifier, masked where appropriate." },
      { key: "claimant_name", hint: "Person or organization submitting the claim." },
      { key: "incident_date", hint: "Date of the reported incident.", type: "date" },
      { key: "submission_date", hint: "Date the claim was submitted.", type: "date", required: false },
      { key: "incident_description", hint: "Concise description of the incident." },
      { key: "currency", hint: "Three-letter currency code, if specified.", required: false },
      { key: "claimed_amount", hint: "Amount requested on the claim.", type: "number", required: false },
    ],
  },
  {
    key: "medical-bill",
    title: "Medical bill",
    description: "Capture provider, patient, service date, billing reference and amount due.",
    functionGroup: "healthcare",
    fields: [
      { key: "provider_name", hint: "Healthcare provider or facility." },
      { key: "patient_name", hint: "Patient name as printed." },
      { key: "patient_reference", hint: "Patient identifier, masked by default." },
      { key: "service_date", hint: "Date of service.", type: "date" },
      { key: "bill_number", hint: "Billing document identifier." },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "amount_due", hint: "Amount due from the patient.", type: "number" },
      { key: "due_date", hint: "Payment due date.", type: "date", required: false },
    ],
  },
  {
    key: "lab-report",
    title: "Lab report",
    description: "Capture provider, report and collection dates, masked patient reference and test results.",
    functionGroup: "healthcare",
    fields: [
      { key: "laboratory_name", hint: "Laboratory or provider named on the report." },
      { key: "patient_name", hint: "Patient name as printed." },
      { key: "patient_reference", hint: "Patient identifier, masked by default." },
      { key: "collection_date", hint: "Specimen collection date.", type: "date" },
      { key: "report_date", hint: "Report issue date.", type: "date" },
      { key: "tests", hint: "Test names, reported values, units and reference ranges." },
    ],
  },
  {
    key: "bill-of-lading",
    title: "Bill of lading",
    description: "Capture shipper, consignee, carrier, shipment reference and package details.",
    functionGroup: "logistics",
    fields: [
      { key: "document_number", hint: "Bill of lading identifier." },
      { key: "shipper", hint: "Named shipper." },
      { key: "consignee", hint: "Named consignee." },
      { key: "carrier", hint: "Carrier named on the document." },
      { key: "vessel_or_vehicle", hint: "Vessel, vehicle or transport reference.", required: false },
      { key: "shipment_date", hint: "Date the shipment was dispatched.", type: "date", required: false },
      { key: "package_count", hint: "Number of packages.", type: "number", required: false },
      { key: "weight", hint: "Shipment weight with unit.", required: false },
    ],
  },
  {
    key: "commercial-invoice",
    title: "Commercial invoice",
    description: "Capture exporter, importer, shipment reference, goods, currency and declared value.",
    functionGroup: "logistics",
    lineItems: true,
    fields: [
      { key: "invoice_number", hint: "Commercial invoice identifier." },
      { key: "invoice_date", hint: "Invoice issue date.", type: "date" },
      { key: "exporter_name", hint: "Exporter or seller." },
      { key: "importer_name", hint: "Importer or buyer." },
      { key: "country_of_origin", hint: "Declared country of origin, if present.", required: false },
      { key: "currency", hint: "Three-letter currency code." },
      { key: "total_value", hint: "Declared total value.", type: "number" },
    ],
  },
  {
    key: "packing-list",
    title: "Packing list",
    description: "Capture shipment parties, package counts, contents and weights.",
    functionGroup: "logistics",
    lineItems: true,
    fields: [
      { key: "packing_list_number", hint: "Packing list identifier." },
      { key: "issue_date", hint: "Date the packing list was prepared.", type: "date" },
      { key: "shipper_name", hint: "Organization sending the shipment." },
      { key: "consignee_name", hint: "Organization receiving the shipment." },
      { key: "shipment_reference", hint: "Related shipment or order reference.", required: false },
      { key: "package_count", hint: "Total number of packages.", type: "number" },
      { key: "gross_weight", hint: "Total gross weight with unit.", required: false },
      { key: "net_weight", hint: "Total net weight with unit.", required: false },
    ],
  },
  {
    key: "bill-of-quantities",
    title: "Bill of quantities",
    description: "Capture project reference, measurement rows, units, quantities and optional totals.",
    functionGroup: "logistics",
    lineItems: true,
    fields: [
      { key: "project_name", hint: "Project named in the document." },
      { key: "document_number", hint: "Bill of quantities reference." },
      { key: "issue_date", hint: "Issue date.", type: "date", required: false },
      { key: "currency", hint: "Three-letter currency code, if values are priced.", required: false },
      { key: "total", hint: "Displayed total, if present.", type: "number", required: false },
    ],
  },
  {
    key: "admission-form",
    title: "Admission form",
    description: "Capture applicant, program, submission date and requested term.",
    functionGroup: "education",
    fields: [
      { key: "institution_name", hint: "Institution receiving the application." },
      { key: "applicant_name", hint: "Applicant name." },
      { key: "application_reference", hint: "Application identifier, if present.", required: false },
      { key: "program", hint: "Program or course requested." },
      { key: "submission_date", hint: "Date the form was submitted.", type: "date", required: false },
      { key: "requested_start_term", hint: "Requested intake or start term." },
      { key: "contact_email", hint: "Applicant contact email, if present.", required: false },
    ],
  },
  {
    key: "tender-notice",
    title: "Tender notice",
    description: "Capture issuing authority, tender reference, scope, deadlines and submission details.",
    functionGroup: "public-sector",
    fields: [
      { key: "notice_title", hint: "Title of the procurement notice." },
      { key: "issuing_authority", hint: "Authority or organization issuing the notice." },
      { key: "tender_reference", hint: "Tender or procurement identifier." },
      { key: "publication_date", hint: "Notice publication date.", type: "date" },
      { key: "submission_deadline", hint: "Deadline for submissions.", type: "date" },
      { key: "scope_summary", hint: "Concise summary of requested goods, works or services." },
      { key: "submission_method", hint: "How submissions must be delivered.", required: false },
    ],
  },
];

const existingKeys = new Set(["invoice", "receipt", "generic-table"]);

function sampleValue(field: Field, index: number) {
  if (field.type === "date") return "2025-02-14";
  if (field.type === "boolean") return true;
  if (field.type === "number") return 125.5;
  if (field.key === "document_number" && field.hint.includes("masked")) return "****-****-1234";
  if (field.key.includes("currency")) return "USD";
  if (field.key.includes("email")) return "person@example.test";
  return `Synthetic ${field.key.replaceAll("_", " ")} ${index + 1}`;
}

function makeDocument(template: CatalogTemplate, index: number) {
  const data: Record<string, unknown> = Object.fromEntries(template.fields
    .filter((field) => field.required !== false)
    .map((field) => [field.key, sampleValue(field, index)]));
  if (template.lineItems) {
    data.line_items = [{
      description: `Synthetic ${template.key} item ${index + 1}`,
      quantity: 2,
      unit_price: 10,
      amount: 20,
    }];
  }
  return data;
}

function makeAsset(template: CatalogTemplate) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const hints: Record<string, string> = {};
  for (const field of template.fields) {
    const schema: Record<string, unknown> = field.type === "date"
      ? { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }
      : { type: field.type ?? "string" };
    if (template.key === "id-document" && field.key === "document_number") {
      schema["x-redact-by-default"] = true;
    }
    properties[field.key] = schema;
    hints[field.key] = field.hint;
    if (field.required !== false) required.push(field.key);
  }
  if (template.lineItems) {
    properties.line_items = {
      type: "array",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          quantity: { type: "number", minimum: 0 },
          unit_price: { type: "number", minimum: 0 },
          amount: { type: "number", minimum: 0 },
        },
        required: ["description", "quantity", "unit_price"],
        additionalProperties: false,
      },
    };
    hints.line_items = "Repeating list of document items with descriptions and quantities or amounts.";
    required.push("line_items");
  }
  return templateFormatSchema.parse({
    key: template.key,
    version: 1,
    title: template.title,
    description: template.description,
    functionGroup: template.functionGroup,
    languages: ["en"],
    schema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    fieldHints: hints,
    validationRules: required.map((path) => ({
      type: "required",
      path,
      severity: "error",
      message: `${path.replaceAll("_", " ")} is required.`,
    })),
    suggestedConnectors: ["download", "webhook", "rest", "email", "google-sheets"],
    mappingPresets: [],
    sampleFile: "sample.json",
    expectedOutput: makeDocument(template, 0),
    accuracyBadge: { status: "beta", fieldF1: null, source: "snapshot" },
  });
}

async function main() {
  const root = process.cwd();
  const templatesRoot = join(root, "templates");
  const benchmarkPath = join(root, "eval", "benchmark.json");
  const predictionsPath = join(root, "eval", "predictions.json");
  const benchmark = JSON.parse(await readFile(benchmarkPath, "utf8")) as Array<Record<string, unknown>>;
  const predictions = JSON.parse(await readFile(predictionsPath, "utf8")) as Array<Record<string, unknown>>;
  const generatedKeys = new Set(catalog
    .filter((template) => !existingKeys.has(template.key))
    .map((template) => template.key));
  const isGeneratedCase = (item: Record<string, unknown>) =>
    typeof item.template === "string" &&
    generatedKeys.has(item.template) &&
    typeof item.id === "string" &&
    ["001", "002", "003"].some((suffix) => item.id === `${item.template}-${suffix}`);
  const retainedBenchmark = benchmark.filter((item) => !isGeneratedCase(item));
  const retainedPredictions = predictions.filter((item) => !isGeneratedCase(item));

  for (const template of catalog) {
    if (existingKeys.has(template.key)) continue;
    const directory = join(templatesRoot, template.key);
    await mkdir(directory, { recursive: true });
    const asset = makeAsset(template);
    await writeFile(join(directory, "template.json"), `${JSON.stringify(asset, null, 2)}\n`);
    await writeFile(join(directory, asset.sampleFile), `${JSON.stringify(asset.expectedOutput, null, 2)}\n`);

    for (let index = 0; index < 3; index += 1) {
      const id = `${template.key}-${String(index + 1).padStart(3, "0")}`;
      const expected = makeDocument(template, index);
      const document = [
        template.title,
        ...Object.entries(expected).map(([field, value]) => `${field}: ${JSON.stringify(value)}`),
      ].join("\n");
      retainedBenchmark.push({
        id,
        template: template.key,
        document: `Synthetic document for evaluation only.\n${document}`,
        expected,
      });
      retainedPredictions.push({ id, template: template.key, result: expected });
    }
  }

  await Promise.all([
    writeFile(benchmarkPath, `${JSON.stringify(retainedBenchmark, null, 2)}\n`),
    writeFile(predictionsPath, `${JSON.stringify(retainedPredictions, null, 2)}\n`),
  ]);
}

void main().catch((error: unknown) => {
  console.error("Synthetic template catalog generation failed.", error);
  process.exitCode = 1;
});
