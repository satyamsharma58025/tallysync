import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { enqueueApprovedRuns } from "@/connectors/triggers";

const deliveryRoles = ["owner", "admin", "reviewer"] as const;
const bodySchema = z.object({
  runIds: z.array(z.uuid()).min(1).max(100),
}).strict();

export async function POST(request: Request) {
  try {
    const actor = await requireRole(...deliveryRoles);
    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Provide between 1 and 100 valid extraction run identifiers." }, { status: 400 });
    }
    const results = await enqueueApprovedRuns(actor.tenantId, [...new Set(parsed.data.runIds)]);
    const hasErrors = results.some(({ result }) =>
      result.state === "ready" && result.errors.length > 0,
    );
    return Response.json({ results }, { status: hasErrors ? 503 : 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to enqueue bulk deliveries.", error);
    return Response.json({ error: "Unable to enqueue bulk deliveries." }, { status: 503 });
  }
}
