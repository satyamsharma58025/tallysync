import { z } from "zod";
import { templateFunctionGroups } from "./template-format";

const plainText = z.string().trim().refine((value) =>
  !/[<>`\u0000-\u001f]/.test(value)
  && !/(ignore\s+(all\s+)?previous\s+instructions|system\s+prompt|instructions?:)/i.test(value),
);

export const customTemplateDescriptionSchema = plainText.min(1).max(500);

export const customTemplateFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  type: z.enum(["string", "number", "integer", "boolean", "date", "enum"]),
  description: plainText.max(300),
  required: z.boolean(),
  enumValues: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
}).strict().superRefine((field, context) => {
  if (field.type === "enum" && !field.enumValues) {
    context.addIssue({
      code: "custom",
      path: ["enumValues"],
      message: "Enum fields must define at least one allowed value.",
    });
  }
  if (field.type !== "enum" && field.enumValues) {
    context.addIssue({
      code: "custom",
      path: ["enumValues"],
      message: "Only enum fields can define allowed values.",
    });
  }
  if (field.enumValues && new Set(field.enumValues).size !== field.enumValues.length) {
    context.addIssue({
      code: "custom",
      path: ["enumValues"],
      message: "Enum values must be unique.",
    });
  }
});

export const customTemplateRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: customTemplateDescriptionSchema,
  functionGroup: z.enum(templateFunctionGroups),
  fields: z.array(customTemplateFieldSchema).min(1).max(100),
}).strict().refine((input) =>
  new Set(input.fields.map((field) => field.key)).size === input.fields.length,
  { message: "Field names must be unique.", path: ["fields"] },
);

export const customTemplateExampleSchema = z.object({
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  sourceText: z.string().trim().min(1).max(4_000),
  expectedOutput: z.record(z.string(), z.unknown()),
}).strict();

export const customTemplateSaveSchema = customTemplateRequestSchema.extend({
  examples: z.array(customTemplateExampleSchema).max(3).default([]),
}).superRefine((input, context) => {
  const hashes = new Set<string>();
  input.examples.forEach((example, index) => {
    if (hashes.has(example.sourceHash)) {
      context.addIssue({
        code: "custom",
        path: ["examples", index, "sourceHash"],
        message: "Sample documents must be unique.",
      });
    }
    hashes.add(example.sourceHash);
    const error = validateCustomTemplateSample(example.expectedOutput, input.fields);
    if (error) {
      context.addIssue({
        code: "custom",
        path: ["examples", index, "expectedOutput"],
        message: error,
      });
    }
  });
});

export const customTemplateInterchangeSchema = z.object({
  format: z.literal("tallysync.custom-template"),
  formatVersion: z.literal(1),
  template: customTemplateRequestSchema,
}).strict();

export type CustomTemplateField = z.infer<typeof customTemplateFieldSchema>;
export type CustomTemplateRequest = z.infer<typeof customTemplateRequestSchema>;

export function customTemplateFromSchema(jsonSchema: unknown) {
  if (!jsonSchema || typeof jsonSchema !== "object" || Array.isArray(jsonSchema)) {
    return { success: false as const };
  }
  const schema = jsonSchema as Record<string, unknown>;
  const properties = schema.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return { success: false as const };
  }
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields: CustomTemplateField[] = [];
  for (const [key, property] of Object.entries(properties)) {
    if (!property || typeof property !== "object" || Array.isArray(property)) {
      return { success: false as const };
    }
    const definition = property as Record<string, unknown>;
    const enumValues = Array.isArray(definition.enum)
      ? definition.enum.filter((value): value is string => typeof value === "string")
      : undefined;
    if (Array.isArray(definition.enum)
      && (definition.type !== "string"
        || !enumValues?.length
        || enumValues.length !== definition.enum.length)) {
      return { success: false as const };
    }
    let type: CustomTemplateField["type"];
    if (definition.format === "date" && definition.type === "string") type = "date";
    else if (definition.type === "string" && enumValues?.length) type = "enum";
    else if (definition.type === "string"
      || definition.type === "number"
      || definition.type === "integer"
      || definition.type === "boolean") type = definition.type;
    else return { success: false as const };
    fields.push({
      key,
      type,
      description: typeof definition.description === "string" ? definition.description : "",
      required: required.includes(key),
      ...(type === "enum" && enumValues ? { enumValues } : {}),
    });
  }
  const parsed = customTemplateRequestSchema.safeParse({
    title: schema.title,
    description: schema.description,
    functionGroup: schema.functionGroup,
    fields,
  });
  return parsed.success
    ? { success: true as const, data: parsed.data }
    : { success: false as const };
}

export function buildCustomTemplateSchema(template: CustomTemplateRequest) {
  const properties = Object.fromEntries(template.fields.map((field) => {
    const schemaType = field.type === "date" || field.type === "enum" ? "string" : field.type;
    return [field.key, {
      type: schemaType,
      ...(field.type === "date" ? { format: "date" } : {}),
      ...(field.type === "enum" ? { enum: field.enumValues } : {}),
      description: field.description,
    }];
  }));
  const required = template.fields.filter((field) => field.required).map((field) => field.key);
  return {
    jsonSchema: {
      title: template.title,
      description: template.description,
      functionGroup: template.functionGroup,
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    rules: required.map((path) => ({
      type: "required",
      path,
      severity: "error",
      message: `${path.replaceAll("_", " ")} is required.`,
    })),
  };
}

export function validateCustomTemplateSample(sample: unknown, fields: readonly CustomTemplateField[]) {
  if (!sample || typeof sample !== "object" || Array.isArray(sample)) {
    return "Sample must be a JSON object.";
  }
  const record = sample as Record<string, unknown>;
  const fieldKeys = new Set(fields.map((field) => field.key));
  const unexpectedKey = Object.keys(record).find((key) => !fieldKeys.has(key));
  if (unexpectedKey) return `Unexpected field "${unexpectedKey}".`;
  for (const field of fields) {
    const value = record[field.key];
    if (field.required && (value === undefined || value === null || value === "")) {
      return `Required field "${field.key}" is missing.`;
    }
    if (value === undefined || value === null || value === "") continue;
    if ((field.type === "number" || field.type === "integer") && typeof value !== "number") {
      return `"${field.key}" must be a number.`;
    }
    if (field.type === "integer" && typeof value === "number" && !Number.isInteger(value)) {
      return `"${field.key}" must be an integer.`;
    }
    if (field.type === "boolean" && typeof value !== "boolean") {
      return `"${field.key}" must be true or false.`;
    }
    if (field.type === "enum" && (typeof value !== "string" || !field.enumValues?.includes(value))) {
      return `"${field.key}" must match one of its allowed values.`;
    }
    if ((field.type === "string" || field.type === "date") && typeof value !== "string") {
      return `"${field.key}" must be text.`;
    }
    if (field.type === "date" && typeof value === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `"${field.key}" must use YYYY-MM-DD format.`;
    }
  }
  return "";
}
