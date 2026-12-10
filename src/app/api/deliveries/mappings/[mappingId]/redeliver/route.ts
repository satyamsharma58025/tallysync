import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { redeliverApprovedRunsForMapping } from "@/connectors/triggers";

const mappingRoles = ["owner", "admin"] as const;
const bodySchema = z.object({ confirm: z.literal(true) }).strict();

export async function POST(
  request: Request,
  { params }: { params: Promise<{ mappingId: string }> },
) {
  try {
    const actor = await requireRole(...mappingRoles);
    const { mappingId } = await params;
    if (!z.uuid().safeParse(mappingId).success) {
      return Response.json({ error: "Mapping not found." }, { status: 404 });
    }
    const body = await request.json().catch(() => undefined);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({
        error: "Explicit confirmation is required to re-deliver approved runs with this mapping version.",
      }, { status: 400 });
    }
    const result = await redeliverApprovedRunsForMapping(actor.tenantId, mappingId, parsed.data.confirm);
    if (result.state === "confirmation_required") {
      return Response.json({ error: "Explicit redelivery confirmation is required." }, { status: 400 });
    }
    if (result.state === "mapping_not_found") {
      return Response.json({ error: "Active mapping not found." }, { status: 404 });
    }
    const hasErrors = result.results.some(({ result: runResult }) => runResult.errors.length > 0);
    return Response.json(result, { status: hasErrors ? 503 : 202 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to redeliver approved runs.", error);
    return Response.json({ error: "Unable to redeliver approved runs." }, { status: 503 });
  }
}
