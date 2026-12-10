import { z } from "zod";
import { templateFunctionGroups } from "./template-format";

const plainText = z.string().trim().refine((value) =>
  !/[<>`\u0000-\u001f]/.test(value)
  && !/(ignore\s+(all\s+)?previous\s+instructions|system\s+prompt|instructions?:)/i.test(value),
);

export const customTemplateDescriptionSchema = plainText.min(1).max(500);

const customFieldTypes = ["string", "number", "integer", "boolean", "date", "enum"] as const;
const maxCustomFieldCount = 100;
const maxCustomFieldDepth = 3;

export type CustomTemplateField = {
  key: string;
  type: (typeof customFieldTypes)[number] | "group" | "table";
  description: string;
  required: boolean;
  enumValues?: string[];
  children?: CustomTemplateField[];
};

function makeCustomTemplateFieldSchema(depth: number): z.ZodType<CustomTemplateField> {
  const childrenSchema = depth < maxCustomFieldDepth
    ? z.array(makeCustomTemplateFieldSchema(depth + 1)).min(1).max(maxCustomFieldCount).optional()
    : z.never().optional();
  return z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    type: z.enum([...customFieldTypes, "group", "table"]),
    description: plainText.max(300),
    required: z.boolean(),
    enumValues: z.array(z.string().trim().min(1).max(120)).min(1).max(100).optional(),
    children: childrenSchema,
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
    if ((field.type === "group" || field.type === "table") && !field.children?.length) {
      context.addIssue({
        code: "custom",
        path: ["children"],
        message: "Groups and repeating tables must contain at least one field.",
      });
    }
    if (field.type !== "group" && field.type !== "table" && field.children) {
      context.addIssue({
        code: "custom",
        path: ["children"],
        message: "Only groups and repeating tables can contain fields.",
      });
    }
    if (field.children && new Set(field.children.map((child) => child.key)).size !== field.children.length) {
      context.addIssue({
        code: "custom",
        path: ["children"],
        message: "Field names must be unique within each group.",
      });
    }
  });
}

export const customTemplateFieldSchema = makeCustomTemplateFieldSchema(1);

function addFieldTreeIssues(
  fields: CustomTemplateField[],
  context: z.RefinementCtx,
  path: Array<string | number> = ["fields"],
  depth = 1,
  count = { value: 0 },
) {
  if (depth > maxCustomFieldDepth) {
    context.addIssue({
      code: "custom",
      path,
      message: `Custom templates support at most ${maxCustomFieldDepth} nested field levels.`,
    });
    return count.value;
  }
  count.value += fields.length;
  if (count.value > maxCustomFieldCount) {
    context.addIssue({
      code: "custom",
      path,
      message: `Custom templates support at most ${maxCustomFieldCount} fields in total.`,
    });
    return count.value;
  }
  fields.forEach((field, index) => {
    if (field.children) {
      addFieldTreeIssues(field.children, context, [...path, index, "children"], depth + 1, count);
    }
  });
  return count.value;
}

export const customTemplateRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: customTemplateDescriptionSchema,
  functionGroup: z.enum(templateFunctionGroups),
  fields: z.array(customTemplateFieldSchema).min(1).max(100),
}).strict().superRefine((input, context) => {
  if (new Set(input.fields.map((field) => field.key)).size !== input.fields.length) {
    context.addIssue({
      code: "custom",
      path: ["fields"],
      message: "Field names must be unique.",
    });
  }
  addFieldTreeIssues(input.fields, context);
});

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

export type CustomTemplateRequest = z.infer<typeof customTemplateRequestSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function customFieldFromSchema(
  key: string,
  rawDefinition: unknown,
  requiredKeys: readonly string[],
): CustomTemplateField | undefined {
  if (!isRecord(rawDefinition)) return undefined;
  const definition = rawDefinition;
  const description = typeof definition.description === "string" ? definition.description : "";
  const required = requiredKeys.includes(key);
  if (definition.type === "object" && isRecord(definition.properties)) {
    const children = Object.entries(definition.properties).map(([childKey, childSchema]) =>
      customFieldFromSchema(
        childKey,
        childSchema,
        Array.isArray(definition.required)
          ? definition.required.filter((item): item is string => typeof item === "string")
          : [],
      ),
    );
    if (children.some((child) => !child)) return undefined;
    return { key, type: "group", description, required, children: children as CustomTemplateField[] };
  }
  const items = definition.items;
  if (definition.type === "array" && isRecord(items) && isRecord(items.properties)) {
    const children = Object.entries(items.properties).map(([childKey, childSchema]) =>
      customFieldFromSchema(
        childKey,
        childSchema,
        Array.isArray(items.required)
          ? items.required.filter((item): item is string => typeof item === "string")
          : [],
      ),
    );
    if (children.some((child) => !child)) return undefined;
    return { key, type: "table", description, required, children: children as CustomTemplateField[] };
  }

  const enumValues = Array.isArray(definition.enum)
    ? definition.enum.filter((value): value is string => typeof value === "string")
    : undefined;
  if (Array.isArray(definition.enum)
    && (definition.type !== "string"
      || !enumValues?.length
      || enumValues.length !== definition.enum.length)) {
    return undefined;
  }
  let type: CustomTemplateField["type"];
  if (definition.format === "date" && definition.type === "string") type = "date";
  else if (definition.type === "string" && enumValues?.length) type = "enum";
  else if (customFieldTypes.includes(definition.type as (typeof customFieldTypes)[number])) {
    type = definition.type as (typeof customFieldTypes)[number];
  } else return undefined;
  if (type === "enum" && !enumValues?.length) return undefined;
  return {
    key,
    type,
    description,
    required,
    ...(type === "enum" && enumValues ? { enumValues } : {}),
  };
}

export function customTemplateFromSchema(jsonSchema: unknown) {
  if (!isRecord(jsonSchema) || !isRecord(jsonSchema.properties)) {
    return { success: false as const };
  }
  const schema = jsonSchema;
  const properties = schema.properties;
  if (!isRecord(properties)) return { success: false as const };
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = Object.entries(properties).map(([key, definition]) =>
    customFieldFromSchema(key, definition, required.filter((item): item is string => typeof item === "string")),
  );
  if (fields.some((field) => !field)) return { success: false as const };
  const parsed = customTemplateRequestSchema.safeParse({
    title: schema.title,
    description: schema.description,
    functionGroup: schema.functionGroup,
    fields: fields as CustomTemplateField[],
  });
  return parsed.success
    ? { success: true as const, data: parsed.data }
    : { success: false as const };
}

export function buildCustomTemplateSchema(template: CustomTemplateRequest) {
  function objectSchema(fields: CustomTemplateField[]) {
    const properties = Object.fromEntries(fields.map((field) => [field.key, fieldSchema(field)]));
    const required = fields.filter((field) => field.required).map((field) => field.key);
    return { type: "object", properties, required, additionalProperties: false };
  }
  function fieldSchema(field: CustomTemplateField): Record<string, unknown> {
    if (field.type === "group") {
      return { ...objectSchema(field.children ?? []), description: field.description };
    }
    if (field.type === "table") {
      return {
        type: "array",
        items: objectSchema(field.children ?? []),
        ...(field.required ? { minItems: 1 } : {}),
        maxItems: 1_000,
        description: field.description,
      };
    }
    const schemaType = field.type === "date" || field.type === "enum" ? "string" : field.type;
    return {
      type: schemaType,
      ...(field.type === "date" ? { format: "date" } : {}),
      ...(field.type === "enum" ? { enum: field.enumValues } : {}),
      description: field.description,
    };
  }

  const root = objectSchema(template.fields);
  return {
    jsonSchema: {
      title: template.title,
      description: template.description,
      functionGroup: template.functionGroup,
      ...root,
    },
    rules: root.required.map((path) => ({
      type: "required",
      path,
      severity: "error",
      message: `${path.replaceAll("_", " ")} is required.`,
    })),
  };
}

export function validateCustomTemplateSample(sample: unknown, fields: readonly CustomTemplateField[]) {
  if (!isRecord(sample)) {
    return "Sample must be a JSON object.";
  }
  return validateObjectValue(sample, fields, "");
}

function validateObjectValue(
  value: Record<string, unknown>,
  fields: readonly CustomTemplateField[],
  parentPath: string,
): string {
  const fieldKeys = new Set(fields.map((field) => field.key));
  const unexpectedKey = Object.keys(value).find((key) => !fieldKeys.has(key));
  if (unexpectedKey) return `Unexpected field "${parentPath ? `${parentPath}.` : ""}${unexpectedKey}".`;

  for (const field of fields) {
    const path = parentPath ? `${parentPath}.${field.key}` : field.key;
    const fieldValue = value[field.key];
    if (field.required && (fieldValue === undefined || fieldValue === null || fieldValue === "")) {
      return `Required field "${path}" is missing.`;
    }
    if (fieldValue === undefined || fieldValue === null || fieldValue === "") continue;

    if (field.type === "group") {
      if (!isRecord(fieldValue)) return `"${path}" must be an object.`;
      const error = validateObjectValue(fieldValue, field.children ?? [], path);
      if (error) return error;
      continue;
    }
    if (field.type === "table") {
      if (!Array.isArray(fieldValue)) return `"${path}" must be a list of rows.`;
      if (field.required && fieldValue.length === 0) return `Required table "${path}" must contain a row.`;
      for (const [index, row] of fieldValue.entries()) {
        if (!isRecord(row)) return `"${path}[${index}]" must be an object.`;
        const error = validateObjectValue(row, field.children ?? [], `${path}[${index}]`);
        if (error) return error;
      }
      continue;
    }
    if ((field.type === "number" || field.type === "integer") && typeof fieldValue !== "number") {
      return `"${path}" must be a number.`;
    }
    if (field.type === "integer" && typeof fieldValue === "number" && !Number.isInteger(fieldValue)) {
      return `"${path}" must be an integer.`;
    }
    if (field.type === "boolean" && typeof fieldValue !== "boolean") {
      return `"${path}" must be true or false.`;
    }
    if (field.type === "enum" && (typeof fieldValue !== "string" || !field.enumValues?.includes(fieldValue))) {
      return `"${path}" must match one of its allowed values.`;
    }
    if ((field.type === "string" || field.type === "date") && typeof fieldValue !== "string") {
      return `"${path}" must be text.`;
    }
    if (field.type === "date" && typeof fieldValue === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(fieldValue)) {
      return `"${path}" must use YYYY-MM-DD format.`;
    }
  }
  return "";
}
