import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { withTenant } from "../src/db";
import { decryptConnectionSecrets } from "../src/connectors/tenant-key-store";
import { emailInboxes, auditEvents } from "../src/db/schema";
import { env } from "../src/env";
import { createInboundEmailSignature } from "../src/ingestion/email-security";
import { imapCredentialsSchema } from "../src/ingestion/imap-credentials";
import { pollImapInbox } from "../src/ingestion/imap-provider";
import { POST as receiveInboundEmail } from "../src/app/api/email/inbound/route";

export async function pollTenantInboundEmail(tenantId: string) {
  const webhookSecret = env.INBOUND_EMAIL_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("INBOUND_EMAIL_WEBHOOK_SECRET is required to process inbound email.");
  }
  const inboxes = await withTenant(tenantId, (tx) =>
    tx.select({
      id: emailInboxes.id,
      encryptedCredentials: emailInboxes.encryptedCredentials,
    }).from(emailInboxes).where(and(
      eq(emailInboxes.tenantId, tenantId),
      eq(emailInboxes.provider, "imap"),
      eq(emailInboxes.enabled, true),
    )),
  );
  let processed = 0;
  for (const inbox of inboxes) {
    try {
      const storedCredentials = await decryptConnectionSecrets(
        tenantId,
        inbox.id,
        inbox.encryptedCredentials,
      );
      const credentials = imapCredentialsSchema.parse({ port: 993, ...storedCredentials });
      processed += await pollImapInbox(credentials, async (source) => {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createInboundEmailSignature(
          timestamp,
          source,
          webhookSecret,
        );
        const response = await receiveInboundEmail(new Request("http://inbound.local/api/email/inbound", {
          method: "POST",
          headers: {
            "content-type": "message/rfc822",
            "x-tallysync-timestamp": timestamp,
            "x-tallysync-signature": `sha256=${signature}`,
          },
          body: new Uint8Array(source),
        }));
        return response.status;
      });
    } catch (error) {
      const failureId = randomUUID();
      const errorCode = error instanceof Error ? error.name.slice(0, 80) : "UnknownError";
      console.error(`Unable to poll tenant IMAP inbox ${inbox.id}; failure ${failureId} (${errorCode}).`);
      await withTenant(tenantId, (tx) => tx.insert(auditEvents).values({
        tenantId,
        action: "email.imap_poll_failed",
        entityType: "inbound_email",
        entityId: inbox.id,
        payload: { failureId, errorCode },
      }));
    }
  }
  return { processed, inboxCount: inboxes.length };
}
