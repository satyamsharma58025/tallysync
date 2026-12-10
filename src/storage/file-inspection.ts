import { createHash } from "node:crypto";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "./upload-constraints";
import type { AntivirusScanner } from "./antivirus";

const signatures: Array<{ contentType: typeof ALLOWED_UPLOAD_TYPES[number]; matches: (bytes: Uint8Array) => boolean }> = [
  {
    contentType: "application/pdf",
    matches: (bytes) => Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-")),
  },
  {
    contentType: "image/jpeg",
    matches: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  {
    contentType: "image/png",
    matches: (bytes) => Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    contentType: "image/tiff",
    matches: (bytes) => {
      const prefix = Buffer.from(bytes.subarray(0, 4));
      return prefix.equals(Buffer.from([0x49, 0x49, 0x2a, 0x00]))
        || prefix.equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]))
        || prefix.equals(Buffer.from([0x49, 0x49, 0x2b, 0x00]))
        || prefix.equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2b]));
    },
  },
  {
    contentType: "application/vnd.ms-excel",
    matches: (bytes) => Buffer.from(bytes.subarray(0, 8)).equals(
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    ),
  },
  {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    matches: (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b
      && bytes[2] === 0x03 && bytes[3] === 0x04,
  },
];

export class UploadInspectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadInspectionError";
  }
}

export function sniffUploadContentType(bytes: Uint8Array): typeof ALLOWED_UPLOAD_TYPES[number] | undefined {
  const signature = signatures.find(({ matches }) => matches(bytes));
  if (signature) return signature.contentType;
  if (!bytes.byteLength || bytes.includes(0)) return undefined;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "text/csv";
  } catch {
    return undefined;
  }
}

export async function inspectUploadedFile(
  bytes: Uint8Array,
  contentType: typeof ALLOWED_UPLOAD_TYPES[number],
  expectedSize: number,
  expectedHash: string,
  scanner: AntivirusScanner,
) {
  if (!bytes.byteLength || bytes.byteLength > MAX_UPLOAD_BYTES || bytes.byteLength !== expectedSize) {
    throw new UploadInspectionError("Uploaded file size does not match its declared details.");
  }
  if (sniffUploadContentType(bytes) !== contentType) {
    throw new UploadInspectionError("Uploaded file content does not match its declared MIME type.");
  }
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== expectedHash) {
    throw new UploadInspectionError("Uploaded file checksum verification failed.");
  }
  await scanner.scan(bytes);
  return actualHash;
}
