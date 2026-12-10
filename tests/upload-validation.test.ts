import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, uploadMetadataSchema } from "../src/storage/upload-validation";
import {
  ClamAvScanner,
  DisabledAntivirusScanner,
  MalwareDetectedError,
} from "../src/storage/antivirus";
import { inspectUploadedFile, sniffUploadContentType, UploadInspectionError } from "../src/storage/file-inspection";
import { sha256File } from "../src/storage/file-hash";
import { createHash } from "node:crypto";
import { createServer } from "node:net";

async function mockClamAv(response: string) {
  const server = createServer((socket) => {
    let request = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      request = Buffer.concat([request, chunk]);
      if (request.byteLength >= 4 && request.subarray(-4).equals(Buffer.alloc(4))) {
        socket.end(Buffer.from(response));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to start ClamAV test server.");
  return { server, port: address.port };
}

const validUpload = {
  name: "report.pdf",
  contentType: "application/pdf",
  size: 1024,
  sha256: "A".repeat(64),
};

describe("document upload metadata", () => {
  it("normalizes the checksum and accepts the 25 MB limit", () => {
    const result = uploadMetadataSchema.parse({ ...validUpload, size: MAX_UPLOAD_BYTES });
    expect(result.sha256).toBe("a".repeat(64));
    expect(result.size).toBe(MAX_UPLOAD_BYTES);
  });

  it("rejects unsupported MIME types, oversized files and invalid hashes", () => {
    expect(uploadMetadataSchema.safeParse({ ...validUpload, contentType: "application/zip" }).success).toBe(false);
    expect(uploadMetadataSchema.safeParse({ ...validUpload, size: MAX_UPLOAD_BYTES + 1 }).success).toBe(false);
    expect(uploadMetadataSchema.safeParse({ ...validUpload, sha256: "not-a-hash" }).success).toBe(false);
  });

  it("calculates SHA-256 without requiring a secure browser context", async () => {
    await expect(sha256File(new Blob(["abc"])))
      .resolves.toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("sniffs supported file signatures instead of trusting the declared MIME type", () => {
    expect(sniffUploadContentType(Buffer.from("%PDF-1.7"))).toBe("application/pdf");
    expect(sniffUploadContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
      .toBe("image/png");
    expect(sniffUploadContentType(Buffer.from("name,total\nExample,12.50"))).toBe("text/csv");
    expect(sniffUploadContentType(Buffer.from([0, 0xff, 0x00]))).toBeUndefined();
  });

  it("rejects MIME spoofing and enforces the file size before scanning", async () => {
    const bytes = Buffer.from("%PDF-1.7");
    const hash = createHash("sha256").update(bytes).digest("hex");
    const scanner = new DisabledAntivirusScanner();
    await expect(inspectUploadedFile(bytes, "image/png", bytes.length, hash, scanner))
      .rejects.toBeInstanceOf(UploadInspectionError);
    await expect(inspectUploadedFile(
      Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x41),
      "text/csv",
      MAX_UPLOAD_BYTES + 1,
      hash,
      scanner,
    )).rejects.toThrow("Uploaded file size does not match its declared details.");
  });

  it("runs through the antivirus interface when scanning is explicitly disabled", async () => {
    const bytes = Buffer.from("%PDF-1.7");
    const hash = createHash("sha256").update(bytes).digest("hex");
    await expect(inspectUploadedFile(
      bytes,
      "application/pdf",
      bytes.length,
      hash,
      new DisabledAntivirusScanner(),
    )).resolves.toBe(hash);
  });

  it("streams files through ClamAV and rejects infected responses", async () => {
    const clean = await mockClamAv("stream: OK\0");
    try {
      await expect(new ClamAvScanner("127.0.0.1", clean.port).scan(Buffer.from("clean file")))
        .resolves.toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) => clean.server.close((error) => error ? reject(error) : resolve()));
    }

    const infected = await mockClamAv("stream: Eicar-Signature FOUND\0");
    try {
      await expect(new ClamAvScanner("127.0.0.1", infected.port).scan(Buffer.from("infected file")))
        .rejects.toBeInstanceOf(MalwareDetectedError);
    } finally {
      await new Promise<void>((resolve, reject) => infected.server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
