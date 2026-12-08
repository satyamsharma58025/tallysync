import { createHash } from "node:crypto";
import { eq, and, isNull, gt } from "drizzle-orm";
import { z } from "zod";
import { requireRole, AuthorizationError } from "@/auth/authorization";
import { getDatabase, withTenant } from "@/db";
import { invitations, memberships, users } from "@/db/schema";

const acceptSchema = z.object({
  tenantId: z.uuid(),
  token: z.string().min(32).max(128),
}).strict();

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin", "reviewer", "uploader", "viewer");
    const body = acceptSchema.safeParse(await request.json());
    if (!body.success) return Response.json({ error: "Invalid invitation link." }, { status: 400 });

    const [account] = await getDatabase().select({ email: users.email })
      .from(users).where(eq(users.id, actor.userId)).limit(1);
    if (!account?.email) return Response.json({ error: "Your account has no verified email." }, { status: 403 });

    const tokenHash = createHash("sha256").update(body.data.token).digest("hex");
    const role = await withTenant(body.data.tenantId, async (tx) => {
      const [invite] = await tx.select().from(invitations).where(and(
        eq(invitations.tokenHash, tokenHash),
        eq(invitations.email, account.email!.toLowerCase()),
        isNull(invitations.acceptedAt),
        gt(invitations.expiresAt, new Date()),
      )).limit(1);
      if (!invite) return null;

      await tx.insert(memberships).values({
        userId: actor.userId,
        tenantId: body.data.tenantId,
        role: invite.role,
      }).onConflictDoNothing();
      await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, invite.id));
      return invite.role;
    });
    if (!role) return Response.json({ error: "Invitation is invalid or expired." }, { status: 404 });

    return Response.json({ status: "accepted", role });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    return Response.json({ error: "Unable to accept the invitation." }, { status: 500 });
  }
}
