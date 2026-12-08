import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, uploadMetadataSchema } from "../src/storage/upload-validation";
import { sha256File } from "../src/storage/file-hash";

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
});
