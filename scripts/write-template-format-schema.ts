import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { templateFormatSchema } from "../src/templates/template-format";

async function main() {
  const jsonSchema = z.toJSONSchema(templateFormatSchema, {
    target: "draft-2020-12",
  });
  await writeFile(
    join(process.cwd(), "templates", "template-format.schema.json"),
    `${JSON.stringify(jsonSchema, null, 2)}\n`,
  );
}

void main().catch((error: unknown) => {
  console.error("Template format schema generation failed.", error);
  process.exitCode = 1;
});
