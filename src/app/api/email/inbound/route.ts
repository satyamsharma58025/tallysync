import { createHash, randomUUID } from "node:crypto";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createTransport } from "nodemailer";
import { simpleParser } from "mailparser";
import { and, eq } from "drizzle-orm";
import { withEmailInboxLookup, withTenant } from "@/db";
import { auditEvents, documents, emailInboxes, inboundEmailEvents } from "@/db/schema";
import { env } from "@/env";
import { getAntivirusScanner, AntivirusUnavailableError, MalwareDetectedError } from "@/storage/antivirus";
import { inspectUploadedFile, UploadInspectionError } from "@/storage/file-inspection";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import {
  INBOUND_EMAIL_RETENTION_DAYS,
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_BYTES,
  MAX_EMAIL_TOTAL_ATTACHMENT_BYTES,
  MAX_INBOUND_EMAIL_BYTES,
  isAutomatedEmail,
  detectEmailAttachmentType,
  normalizeEmailAddress,
  senderIsAllowed,
  verifyInboundEmailSignature,
} from "@/ingestion/email-security";

async function readBoundedBody(request: Request) {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 1) throw new RangeError("Invalid message content length.");
    if (length > MAX_INBOUND_EMAIL_BYTES) throw new RangeError("Inbound email exceeds the 64 MB message limit.");
  }
  if (!request.body) throw new RangeError("Inbound email message body is missing.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_INBOUND_EMAIL_BYTES) {
      await reader.cancel();
      throw new RangeError("Inbound email exceeds the 64 MB message limit.");
    }
    chunks.push(value);
  }
  if (!total) throw new RangeError("Inbound email message body is missing.");
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function listRecipients(value: Awaited<ReturnType<typeof simpleParser>>["to"]) {
  if (!value) return [];
  const objects = Array.isArray(value) ? value : [value];
  return objects.flatMap((object) => object.value.flatMap((entry) => entry.address ? [entry.address] : []));
}

function ownSmtpAddress() {
  const match = /<([^<>]+)>/.exec(env.SMTP_FROM ?? "");
  return normalizeEmailAddress(match?.[1] ?? env.SMTP_FROM ?? "");
}

export async function POST(request: Request) {
  let rawObjectKey: string | undefined;
  let storedEvent: { tenantId: string; id: string } | undefined;
  try {
    if (!env.INBOUND_EMAIL_WEBHOOK_SECRET) {
      return Response.json({ error: "Inbound email is not configured." }, { status: 503 });
    }
    const raw = await readBoundedBody(request);
    if (!verifyInboundEmailSignature(
      request.headers.get("x-tallysync-timestamp"),
      request.headers.get("x-tallysync-signature"),
      raw,
      env.INBOUND_EMAIL_WEBHOOK_SECRET,
    )) {
      return Response.json({ error: "Invalid or expired email provider signature." }, { status: 401 });
    }

    let parsed;
    try {
      parsed = await simpleParser(Buffer.from(raw));
    } catch (error) {
      console.warn("Signed inbound email could not be parsed.", error);
      return Response.json({ error: "The signed email is malformed." }, { status: 400 });
    }
    const sender = parsed.from?.value[0]?.address;
    const messageId = parsed.messageId?.trim();
    const recipients = listRecipients(parsed.to);
    if (!sender || !messageId || messageId.length > 512 || !recipients.length) {
      return Response.json({ error: "Email must include a sender, recipient and valid Message-ID." }, { status: 400 });
    }

    let inbox: {
      id: string;
      tenantId: string;
      address: string;
      allowedSenders: string[];
      enabled: boolean;
      replyWithStatus: boolean;
    } | undefined;
    for (const recipient of recipients) {
      const [match] = await withEmailInboxLookup(normalizeEmailAddress(recipient), (tx) =>
        tx.select({
          id: emailInboxes.id,
          tenantId: emailInboxes.tenantId,
          address: emailInboxes.address,
          allowedSenders: emailInboxes.allowedSenders,
          enabled: emailInboxes.enabled,
          replyWithStatus: emailInboxes.replyWithStatus,
        }).from(emailInboxes).where(and(
          eq(emailInboxes.address, normalizeEmailAddress(recipient)),
          eq(emailInboxes.enabled, true),
        )).limit(1),
      );
      if (match) {
        inbox = match;
        break;
      }
    }
    if (!inbox) return Response.json({ error: "No active inbox matches this recipient." }, { status: 404 });

    const [existing] = await withTenant(inbox.tenantId, (tx) =>
      tx.select({ id: inboundEmailEvents.id, status: inboundEmailEvents.status })
        .from(inboundEmailEvents).where(and(
          eq(inboundEmailEvents.tenantId, inbox.tenantId),
          eq(inboundEmailEvents.providerMessageId, messageId),
        )).limit(1),
    );
    if (existing) return Response.json({ duplicate: true, status: existing.status });

    const storage = await getObjectStorage();
    const rawSha256 = createHash("sha256").update(raw).digest("hex");
    rawObjectKey = `${inbox.tenantId}/inbound-email/${rawSha256}`;
    await storage.client.send(new PutObjectCommand({
      Bucket: storage.bucket,
      Key: rawObjectKey,
      Body: raw,
      ContentType: "message/rfc822",
      Metadata: { sha256: rawSha256, messageid: createHash("sha256").update(messageId).digest("hex") },
    }));

    const now = new Date();
    const [event] = await withTenant(inbox.tenantId, (tx) =>
      tx.insert(inboundEmailEvents).values({
        tenantId: inbox.tenantId,
        inboxId: inbox.id,
        providerMessageId: messageId,
        sender: normalizeEmailAddress(sender),
        rawStorageKey: rawObjectKey!,
        rawSha256,
        status: "received",
        expiresAt: new Date(now.getTime() + INBOUND_EMAIL_RETENTION_DAYS * 24 * 60 * 60 * 1000),
      }).onConflictDoNothing({
        target: [inboundEmailEvents.tenantId, inboundEmailEvents.providerMessageId],
      }).returning({ id: inboundEmailEvents.id }),
    );
    if (!event) return Response.json({ duplicate: true });
    storedEvent = { tenantId: inbox.tenantId, id: event.id };

    if (!senderIsAllowed(sender, inbox.allowedSenders)
      || isAutomatedEmail(parsed.headers, sender, ownSmtpAddress())) {
      const reason = !senderIsAllowed(sender, inbox.allowedSenders) ? "sender_not_allowed" : "automated_message";
      await withTenant(inbox.tenantId, async (tx) => {
        await tx.update(inboundEmailEvents).set({ status: "rejected", errorCode: reason })
          .where(eq(inboundEmailEvents.id, event.id));
        await tx.insert(auditEvents).values({
          tenantId: inbox.tenantId,
          action: "email.rejected",
          entityType: "inbound_email",
          entityId: event.id,
          payload: { reason, messageIdHash: createHash("sha256").update(messageId).digest("hex") },
        });
      });
      return Response.json({ accepted: false, reason }, { status: 202 });
    }

    if (parsed.attachments.length > MAX_EMAIL_ATTACHMENTS) {
      await withTenant(inbox.tenantId, (tx) =>
        tx.update(inboundEmailEvents).set({ status: "rejected", errorCode: "too_many_attachments" })
          .where(eq(inboundEmailEvents.id, event.id)),
      );
      return Response.json({ accepted: false, error: "Email exceeds the 10 attachment limit." }, { status: 202 });
    }

    const outcomes: Array<{ name: string; status: "uploaded" | "duplicate" | "failed"; documentId?: string; error?: string }> = [];
    let totalAttachmentBytes = 0;
    for (const [index, attachment] of parsed.attachments.entries()) {
      const name = (attachment.filename ?? `attachment-${index + 1}`)
        .replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 255);
      const bytes = new Uint8Array(attachment.content);
      totalAttachmentBytes += bytes.byteLength;
      try {
        if (!name || bytes.byteLength < 1 || bytes.byteLength > MAX_EMAIL_ATTACHMENT_BYTES
          || totalAttachmentBytes > MAX_EMAIL_TOTAL_ATTACHMENT_BYTES) {
          throw new UploadInspectionError("Attachment exceeds its per-file or total message size limit.");
        }
        const detectedType = detectEmailAttachmentType(name, bytes);
        if (!detectedType) {
          throw new UploadInspectionError("Attachment file type is unsupported or does not match its contents.");
        }
        const sha256 = await inspectUploadedFile(
          bytes,
          detectedType,
          bytes.byteLength,
          createHash("sha256").update(bytes).digest("hex"),
          getAntivirusScanner(),
        );
        const [duplicate] = await withTenant(inbox.tenantId, (tx) =>
          tx.select({ id: documents.id }).from(documents).where(and(
            eq(documents.tenantId, inbox.tenantId),
            eq(documents.sha256, sha256),
          )).limit(1),
        );
        if (duplicate) {
          outcomes.push({ name, status: "duplicate", documentId: duplicate.id });
          continue;
        }

        const documentId = randomUUID();
        const documentKey = `${inbox.tenantId}/${documentId}`;
        await storage.client.send(new PutObjectCommand({
          Bucket: storage.bucket,
          Key: documentKey,
          Body: bytes,
          ContentType: detectedType,
          Metadata: { sha256, source: "inbound-email" },
        }));
        const [created] = await withTenant(inbox.tenantId, async (tx) => {
          const inserted = await tx.insert(documents).values({
            id: documentId,
            tenantId: inbox.tenantId,
            name,
            status: "uploaded",
            storageKey: documentKey,
            sha256,
            metadata: {
              contentType: detectedType,
              size: bytes.byteLength,
              ingestion: "email",
              inboundEmailEventId: event.id,
            },
          }).onConflictDoNothing({ target: [documents.tenantId, documents.sha256] })
            .returning({ id: documents.id });
          if (inserted.length) {
            await tx.insert(auditEvents).values({
              tenantId: inbox.tenantId,
              action: "document.email_upload",
              entityType: "document",
              entityId: documentId,
              payload: { inboundEmailEventId: event.id, sha256 },
            });
            return inserted;
          }
          return tx.select({ id: documents.id }).from(documents)
            .where(and(eq(documents.tenantId, inbox.tenantId), eq(documents.sha256, sha256))).limit(1);
        });
        if (!created) throw new Error("Email attachment document insert returned no row.");
        if (created.id !== documentId) {
          await storage.client.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: documentKey }));
          outcomes.push({ name, status: "duplicate", documentId: created.id });
        } else {
          outcomes.push({ name, status: "uploaded", documentId });
        }
      } catch (error) {
        if (error instanceof UploadInspectionError || error instanceof MalwareDetectedError) {
          outcomes.push({ name, status: "failed", error: error.message });
        } else if (error instanceof AntivirusUnavailableError) {
          outcomes.push({ name, status: "failed", error: "Malware scan is temporarily unavailable." });
        } else {
          console.error("Unable to process signed inbound email attachment.", error);
          outcomes.push({ name, status: "failed", error: "Unable to process this attachment." });
        }
      }
    }

    const failed = outcomes.some((outcome) => outcome.status === "failed");
    const accepted = outcomes.filter((outcome) => outcome.status === "uploaded").length;
    await withTenant(inbox.tenantId, async (tx) => {
      await tx.update(inboundEmailEvents).set({
        status: failed ? "partial" : "processed",
        attachmentResults: outcomes,
      }).where(eq(inboundEmailEvents.id, event.id));
      await tx.insert(auditEvents).values({
        tenantId: inbox.tenantId,
        action: "email.processed",
        entityType: "inbound_email",
        entityId: event.id,
        payload: {
          messageIdHash: createHash("sha256").update(messageId).digest("hex"),
          attachmentCount: outcomes.length,
          uploadedCount: accepted,
          failedCount: outcomes.filter((outcome) => outcome.status === "failed").length,
        },
      });
    });

    if (inbox.replyWithStatus && env.SMTP_HOST && env.SMTP_FROM) {
      try {
        const transport = createTransport({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT ?? 1025,
          secure: (env.SMTP_PORT ?? 1025) === 465,
          ...(env.SMTP_USER && env.SMTP_PASSWORD
            ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } }
            : {}),
        });
        await transport.sendMail({
          from: env.SMTP_FROM,
          to: sender,
          subject: "Document ingestion status",
          text: `${accepted} attachment(s) uploaded; ${outcomes.filter((outcome) => outcome.status === "duplicate").length} duplicate(s); ${outcomes.filter((outcome) => outcome.status === "failed").length} failed.`,
          headers: { "Auto-Submitted": "auto-replied", "X-TallySync-Loop": "true" },
        });
      } catch (error) {
        console.error("Unable to send inbound email status reply.", error);
      }
    }
    return Response.json({
      accepted: true,
      messageId: createHash("sha256").update(messageId).digest("hex"),
      attachments: outcomes,
    }, { status: 202 });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 413 });
    if (storedEvent) {
      try {
        await withTenant(storedEvent.tenantId, (tx) =>
          tx.update(inboundEmailEvents).set({ status: "failed", errorCode: "processing_failed" })
            .where(eq(inboundEmailEvents.id, storedEvent!.id)),
        );
      } catch (recordError) {
        console.error("Unable to record inbound email processing failure.", recordError);
      }
    } else if (rawObjectKey) {
      console.error("An inbound email raw object was stored before event registration.", rawObjectKey);
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to process signed inbound email.", error);
    return Response.json({ error: "Unable to process signed inbound email." }, { status: 500 });
  }
}
