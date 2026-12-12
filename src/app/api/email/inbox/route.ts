import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { withTenant } from "@/db";
import { auditEvents, emailInboxes } from "@/db/schema";
import { decryptConnectionSecrets, encryptConnectionSecrets } from "@/connectors/tenant-key-store";
import { imapCredentialsSchema } from "@/ingestion/imap-credentials";
import { scheduleEmailRetention } from "@/queue/email-retention";
import { scheduleEmailPolling, unscheduleEmailPolling } from "@/queue/email-polling";

const senderSchema = z.string().email().max(320).transform((value) => value.toLocaleLowerCase("en-US"));
const imapUpdateSchema = z.object({
  host: z.string().trim().min(1).max(253).optional(),
  user: z.string().trim().min(1).max(320).optional(),
  password: z.string().min(1).max(1024).optional(),
  mailbox: z.string().trim().min(1).max(255).optional(),
}).strict();
const updateSchema = z.object({
  allowedSenders: z.array(senderSchema).max(100),
  enabled: z.boolean(),
  replyWithStatus: z.boolean(),
  provider: z.enum(["webhook", "imap"]).optional(),
  imap: imapUpdateSchema.optional(),
}).strict();

export async function GET() {
  try {
    const actor = await requireRole("owner", "admin");
    const [inbox] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: emailInboxes.id,
        address: emailInboxes.address,
        allowedSenders: emailInboxes.allowedSenders,
        provider: emailInboxes.provider,
        enabled: emailInboxes.enabled,
        replyWithStatus: emailInboxes.replyWithStatus,
      }).from(emailInboxes).where(eq(emailInboxes.tenantId, actor.tenantId)).limit(1),
    );
    return Response.json({
      inbox: inbox ? { ...inbox, imapConfigured: inbox.provider === "imap" } : null,
      configured: Boolean(env.INBOUND_EMAIL_DOMAIN),
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to load inbound email settings.", error);
    return Response.json({ error: "Unable to load inbound email settings." }, { status: 500 });
  }
}

export async function POST() {
  try {
    const actor = await requireRole("owner", "admin");
    if (!env.INBOUND_EMAIL_DOMAIN || !env.INBOUND_EMAIL_WEBHOOK_SECRET) {
      return Response.json({ error: "Inbound email requires INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_WEBHOOK_SECRET." }, { status: 503 });
    }
    await scheduleEmailRetention(actor.tenantId);
    const result = await withTenant(actor.tenantId, async (tx) => {
      const [existing] = await tx.select({ id: emailInboxes.id }).from(emailInboxes)
        .where(eq(emailInboxes.tenantId, actor.tenantId)).limit(1);
      if (existing) return { state: "exists" as const };
      const address = `inbound-${randomUUID().replaceAll("-", "")}@${env.INBOUND_EMAIL_DOMAIN}`;
      const [created] = await tx.insert(emailInboxes).values({
        tenantId: actor.tenantId,
        address,
        allowedSenders: [],
        enabled: true,
      }).returning({
        id: emailInboxes.id,
        address: emailInboxes.address,
        allowedSenders: emailInboxes.allowedSenders,
        provider: emailInboxes.provider,
        enabled: emailInboxes.enabled,
        replyWithStatus: emailInboxes.replyWithStatus,
      });
      if (!created) throw new Error("Inbound email inbox creation returned no row.");
      return { state: "created" as const, inbox: created };
    });
    if (result.state === "exists") return Response.json({ error: "This workspace already has an inbound email address." }, { status: 409 });
    return Response.json({
      inbox: { ...result.inbox, imapConfigured: false },
    }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to create inbound email address.", error);
    return Response.json({ error: "Unable to create inbound email address." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const parsed = updateSchema.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) return Response.json({ error: "Invalid inbound email settings." }, { status: 400 });
    if (parsed.data.replyWithStatus && (!env.SMTP_HOST || !env.SMTP_FROM)) {
      return Response.json({ error: "Status replies require SMTP_HOST and SMTP_FROM." }, { status: 409 });
    }
    const [existing] = await withTenant(actor.tenantId, (tx) =>
      tx.select({
        id: emailInboxes.id,
        provider: emailInboxes.provider,
        encryptedCredentials: emailInboxes.encryptedCredentials,
      }).from(emailInboxes).where(eq(emailInboxes.tenantId, actor.tenantId)).limit(1),
    );
    if (!existing) return Response.json({ error: "Create an inbound email address first." }, { status: 404 });

    const provider = parsed.data.provider ?? existing.provider;
    let encryptedCredentials: typeof existing.encryptedCredentials = {};
    if (provider === "imap") {
      const current = Object.keys(existing.encryptedCredentials).length
        ? await decryptConnectionSecrets(actor.tenantId, existing.id, existing.encryptedCredentials)
        : {};
      const credentials = imapCredentialsSchema.safeParse({
        ...current,
        ...parsed.data.imap,
        port: 993,
      });
      if (!credentials.success) {
        return Response.json({
          error: "Configure a valid public IMAP hostname, username, password and mailbox before enabling IMAP.",
        }, { status: 400 });
      }
      encryptedCredentials = await encryptConnectionSecrets(
        actor.tenantId,
        existing.id,
        {
          host: credentials.data.host,
          user: credentials.data.user,
          password: credentials.data.password,
          mailbox: credentials.data.mailbox,
        },
      );
    }

    const [updated] = await withTenant(actor.tenantId, async (tx) => {
      const rows = await tx.update(emailInboxes).set({
        allowedSenders: [...new Set(parsed.data.allowedSenders)],
        provider,
        encryptedCredentials,
        enabled: parsed.data.enabled,
        replyWithStatus: parsed.data.replyWithStatus,
        updatedAt: new Date(),
      }).where(and(
        eq(emailInboxes.tenantId, actor.tenantId),
        eq(emailInboxes.id, existing.id),
      )).returning({
        id: emailInboxes.id,
        address: emailInboxes.address,
        allowedSenders: emailInboxes.allowedSenders,
        provider: emailInboxes.provider,
        enabled: emailInboxes.enabled,
        replyWithStatus: emailInboxes.replyWithStatus,
      });
      await tx.insert(auditEvents).values({
        tenantId: actor.tenantId,
        action: "email.inbox_updated",
        entityType: "inbound_email",
        entityId: existing.id,
        payload: { provider, enabled: parsed.data.enabled },
      });
      return rows;
    });
    if (!updated) throw new Error("Inbound email inbox update returned no row.");
    if (provider === "imap" && updated.enabled) await scheduleEmailPolling(actor.tenantId);
    else await unscheduleEmailPolling(actor.tenantId);
    return Response.json({
      inbox: { ...updated, imapConfigured: provider === "imap" },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to update inbound email settings.", error);
    return Response.json({ error: "Unable to update inbound email settings." }, { status: 500 });
  }
}
