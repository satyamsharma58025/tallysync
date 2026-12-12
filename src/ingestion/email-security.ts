import { createHmac, timingSafeEqual } from "node:crypto";
import { sniffUploadContentType } from "@/storage/file-inspection";
import type { ALLOWED_UPLOAD_TYPES } from "@/storage/upload-constraints";

export const MAX_INBOUND_EMAIL_BYTES = 64 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_EMAIL_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_EMAIL_ATTACHMENTS = 10;
export const INBOUND_EMAIL_RETENTION_DAYS = 30;
export const INBOUND_EMAIL_SIGNATURE_WINDOW_SECONDS = 300;
const extensionContentTypes: Record<string, typeof ALLOWED_UPLOAD_TYPES[number]> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".csv": "text/csv",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function verifyInboundEmailSignature(
  timestampHeader: string | null,
  signatureHeader: string | null,
  rawBody: Uint8Array,
  secret: string,
  nowMilliseconds = Date.now(),
) {
  if (!timestampHeader || !signatureHeader || !/^\d{10}$/.test(timestampHeader)) return false;
  const timestamp = Number(timestampHeader);
  if (Math.abs(Math.floor(nowMilliseconds / 1000) - timestamp) > INBOUND_EMAIL_SIGNATURE_WINDOW_SECONDS) {
    return false;
  }
  const supplied = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;
  if (!/^[a-f\d]{64}$/i.test(supplied)) return false;
  const expected = createHmac("sha256", secret)
    .update(timestampHeader)
    .update(".")
    .update(rawBody)
    .digest();
  const actual = Buffer.from(supplied, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createInboundEmailSignature(
  timestamp: string,
  rawBody: Uint8Array,
  secret: string,
) {
  return createHmac("sha256", secret)
    .update(timestamp)
    .update(".")
    .update(rawBody)
    .digest("hex");
}

export function normalizeEmailAddress(value: string) {
  return value.trim().toLocaleLowerCase("en-US");
}

export function senderIsAllowed(sender: string, allowlist: string[]) {
  const normalizedSender = normalizeEmailAddress(sender);
  return allowlist.some((entry) => normalizeEmailAddress(entry) === normalizedSender);
}

export function isAutomatedEmail(headers: Map<string, unknown>, sender: string, ownAddress?: string) {
  const autoSubmitted = String(headers.get("auto-submitted") ?? "").trim().toLowerCase();
  const suppress = String(headers.get("x-auto-response-suppress") ?? "").trim();
  const loopHeader = String(headers.get("x-tallysync-loop") ?? "").trim();
  return (autoSubmitted !== "" && autoSubmitted !== "no")
    || suppress !== ""
    || loopHeader !== ""
    || (ownAddress !== undefined && normalizeEmailAddress(sender) === normalizeEmailAddress(ownAddress));
}

export function detectEmailAttachmentType(name: string, bytes: Uint8Array) {
  const extension = name.slice(name.lastIndexOf(".")).toLocaleLowerCase("en-US");
  const detected = sniffUploadContentType(bytes);
  return detected && extensionContentTypes[extension] === detected ? detected : undefined;
}
