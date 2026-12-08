import { createHash, randomBytes } from "node:crypto";
import { createTransport } from "nodemailer";
import { z } from "zod";
import { env } from "@/env";
import { requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { invitations } from "@/db/schema";

const inviteSchema = z.object({
  email: z.email().transform((email) => email.toLowerCase()),
  role: z.enum(["admin", "reviewer", "uploader", "viewer"]),
}).strict();

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const parsed = inviteSchema.safeParse(await request.json());
    if (!parsed.success) {
      return Response.json({ error: "Invalid invitation details." }, { status: 400 });
    }
    if (parsed.data.role === "admin" && actor.role !== "owner") {
      return Response.json({ error: "Only an owner can invite an administrator." }, { status: 403 });
    }
    if (!env.SMTP_HOST || !env.SMTP_FROM || !env.AUTH_URL) {
      return Response.json({ error: "Email delivery is not configured." }, { status: 503 });
    }

    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await withTenant(actor.tenantId, async (tx) => {
      await tx.insert(invitations).values({
        tenantId: actor.tenantId,
        email: parsed.data.email,
        role: parsed.data.role,
        tokenHash,
        expiresAt,
      });
    });

    const link = new URL("/invite", env.AUTH_URL);
    link.searchParams.set("tenantId", actor.tenantId);
    link.searchParams.set("token", token);
    const transporter = createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT ?? 1025,
      secure: (env.SMTP_PORT ?? 1025) === 465,
      ...(env.SMTP_USER && env.SMTP_PASSWORD
        ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }
        : {}),
    });
    await transporter.sendMail({
      from: env.SMTP_FROM,
      to: parsed.data.email,
      subject: "You are invited to a workspace",
      text: `Accept this invitation within 7 days: ${link.toString()}`,
    });

    return Response.json({ status: "sent" }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && "status" in error) {
      const status = error.status;
      if (status === 401 || status === 403) {
        return Response.json({ error: error.message }, { status });
      }
    }
    return Response.json({ error: "Unable to send the invitation." }, { status: 500 });
  }
}
