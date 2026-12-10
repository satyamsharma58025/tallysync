import { z } from "zod";

export const mappingRuleSchema = z.object({
  sourcePath: z.string().trim().min(1).max(500),
  destinationPath: z.string().trim().min(1).max(500),
  transform: z.object({
    type: z.literal("identity"),
  }).strict().default({ type: "identity" }),
}).strict();

export const mappingRulesSchema = z.array(mappingRuleSchema).max(500)
  .superRefine((rules, context) => {
    const destinations = new Set<string>();
    for (const [index, rule] of rules.entries()) {
      if (destinations.has(rule.destinationPath)) {
        context.addIssue({
          code: "custom",
          path: [index, "destinationPath"],
          message: "Each destination field can only be mapped once.",
        });
      }
      destinations.add(rule.destinationPath);
    }
  });

export type MappingRule = z.infer<typeof mappingRuleSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function schemaFieldPaths(value: unknown, prefix = ""): string[] {
  if (!isRecord(value)) return prefix ? [prefix] : [];
  if (isRecord(value.properties)) {
    return Object.entries(value.properties).flatMap(([key, child]) =>
      schemaFieldPaths(child, prefix ? `${prefix}.${key}` : key),
    );
  }
  if (value.type === "array" && isRecord(value.items)) {
    return schemaFieldPaths(value.items, `${prefix}[]`);
  }
  return prefix ? [prefix] : [];
}
