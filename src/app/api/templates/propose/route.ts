import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { customTemplateDescriptionSchema } from "@/templates/custom-template";
import { proposeCustomTemplate } from "@/templates/ai-proposal";

const requestSchema = z.object({
  description: customTemplateDescriptionSchema,
}).strict();

export async function POST(request: Request) {
  try {
    await requireRole("owner", "admin");
    if (!env.CLAUDE_API_KEY) {
      return Response.json({ error: "AI schema proposals are not configured." }, { status: 503 });
    }

    const body = await request.json().catch(() => undefined);
    const parsedBody = requestSchema.safeParse(body);
    if (!parsedBody.success) {
      return Response.json({ error: "Provide a plain-language document description." }, { status: 400 });
    }
    const proposal = await proposeCustomTemplate(parsedBody.data.description);
    return Response.json(proposal);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof z.ZodError) {
      return Response.json({ error: "The proposed template did not pass validation." }, { status: 422 });
    }
    console.error(
      "Unable to propose a custom template.",
      error instanceof Error ? error.name : "Unknown error",
    );
    return Response.json({ error: "Unable to propose a custom template." }, { status: 502 });
  }
}
