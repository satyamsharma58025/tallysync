import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { templateFormatSchema } from "../src/templates/template-format";

async function main() {
  const root = join(process.cwd(), "templates");
  const directories = await readdir(root, { withFileTypes: true });
  let count = 0;
  for (const directory of directories.filter((entry) => entry.isDirectory())) {
    const templateDirectory = join(root, directory.name);
    const source = JSON.parse(
      await readFile(join(templateDirectory, "template.json"), "utf8"),
    ) as unknown;
    const template = templateFormatSchema.parse(source);
    if (template.key !== directory.name) {
      throw new Error(`Template directory "${directory.name}" does not match key "${template.key}".`);
    }
    const sample = JSON.parse(
      await readFile(join(templateDirectory, template.sampleFile), "utf8"),
    ) as unknown;
    if (JSON.stringify(sample) !== JSON.stringify(template.expectedOutput)) {
      throw new Error(`Template "${template.key}" expected output differs from its synthetic sample.`);
    }
    count += 1;
  }
  if (!count) throw new Error("No template assets were found.");
  console.info(`Validated ${count} template assets.`);
}

void main().catch((error: unknown) => {
  console.error("Template validation failed.", error);
  process.exitCode = 1;
});
