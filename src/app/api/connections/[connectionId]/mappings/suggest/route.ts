import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { mappingRulesSchema } from "@/connectors/mapping-rules";
import type { MappingRule } from "@/connectors/mapping-rules";
import { documentIdSchema } from "@/storage/upload-validation";

const suggestRoles = ["owner", "admin"] as const;
const bodySchema = z.object({
  sourceFields: z.array(z.string().min(1).max(500)).min(1).max(500),
  destinationFields: z.array(z.string().min(1).max(500)).min(1).max(500),
}).strict();

const responseSchema = z.object({
  content: z.array(z.object({
    type: z.string(),
    text: z.string().optional(),
  })),
});

export async function POST(
  request: Request,
  { params }: { params: Promise<{ connectionId: string }> },
) {
  try {
    const actor = await requireRole(...suggestRoles);
    void actor;
    const { connectionId } = await params;
    if (!documentIdSchema.safeParse(connectionId).success) {
      return Response.json({ error: "Connection not found." }, { status: 404 });
    }
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "AI mapping suggestions are not configured.", suggestions: [] }, { status: 503 });
    }

    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Source and destination fields are required." }, { status: 400 });
    }

    const schema = {
      type: "object",
      properties: {
        suggestions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              sourcePath: { type: "string" },
              destinationPath: { type: "string" },
              transform: {
                type: "object",
                properties: { type: { type: "string", enum: ["identity"] } },
                required: ["type"],
                additionalProperties: false,
              },
              reason: { type: "string" },
            },
            required: ["sourcePath", "destinationPath", "transform", "reason"],
            additionalProperties: false,
          },
        },
      },
      required: ["suggestions"],
      additionalProperties: false,
    };
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.CLAUDE_API_KEY,
        "anthropic-version": "2026-10-21",
      },
      body: JSON.stringify({
        model: env.CLAUDE_MODEL ?? "claude-sonnet-4-6",
        max_tokens: 4096,
        system: "Document-mapping assistant. Suggestions are untrusted recommendations only. Return only plausible field matches; never include fields outside the supplied lists.",
        messages: [{
          role: "user",
          content: `Source fields:\n${JSON.stringify(parsed.data.sourceFields)}\nDestination fields:\n${JSON.stringify(parsed.data.destinationFields)}\nPropose at most 50 identity mappings. Do not auto-map obviously unrelated fields.`,
        }],
        output_config: { format: { type: "json_schema", schema } },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      return Response.json({ error: "AI mapping service is unavailable.", suggestions: [] }, { status: 502 });
    }
    const message = responseSchema.parse(await response.json());
    const text = message.content.find((block) => block.type === "text")?.text;
    if (!text) return Response.json({ suggestions: [] });
    const candidate = z.object({
      suggestions: z.array(z.object({
        sourcePath: z.string(),
        destinationPath: z.string(),
        transform: z.object({ type: z.literal("identity") }),
        reason: z.string().max(300),
      })).max(50),
    }).safeParse(JSON.parse(text) as unknown);
    if (!candidate.success) return Response.json({ suggestions: [] });

    const sourceSet = new Set(parsed.data.sourceFields);
    const destinationSet = new Set(parsed.data.destinationFields);
    const suggestions = candidate.data.suggestions.filter((suggestion) =>
      sourceSet.has(suggestion.sourcePath) && destinationSet.has(suggestion.destinationPath),
    );
    const rules = suggestions.map((suggestion): MappingRule => ({
      sourcePath: suggestion.sourcePath,
      destinationPath: suggestion.destinationPath,
      transform: { type: "identity" },
    }));
    const valid = mappingRulesSchema.safeParse(rules);
    return Response.json({
      suggestions: valid.success ? suggestions : [],
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to suggest mapping rules.", error);
    return Response.json({ error: "Unable to suggest mapping rules.", suggestions: [] }, { status: 500 });
  }
}
