import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  extractZipEntries,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_COMPRESSION_RATIO,
  ZipIngestionError,
} from "../src/storage/zip-ingestion";

function findSignature(bytes: Uint8Array, signature: number, start = 0) {
  for (let offset = start; offset <= bytes.byteLength - 4; offset += 1) {
    if (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true) === signature) {
      return offset;
    }
  }
  throw new Error("ZIP signature was not found.");
}

describe("bounded ZIP ingestion", () => {
  it("extracts ordinary nested entries without writing archive paths to disk", () => {
    const archive = zipSync({
      "batch/invoice.csv": strToU8("invoice,total\nA-1,12.50"),
    });
    expect(extractZipEntries(archive)).toMatchObject([
      { name: "batch/invoice.csv" },
    ]);
  });

  it.each(["../escape.csv", "/absolute.csv", "folder\\escape.csv", "C:/escape.csv"])(
    "rejects unsafe archive path %s",
    (name) => {
      const archive = zipSync({ [name]: strToU8("data") });
      expect(() => extractZipEntries(archive)).toThrow(ZipIngestionError);
    },
  );

  it("rejects archives with an excessive compression ratio before decompression", () => {
    const archive = zipSync({
      "large.csv": strToU8("A".repeat(MAX_ZIP_COMPRESSION_RATIO * 1024)),
    }, { level: 9 });
    expect(() => extractZipEntries(archive)).toThrow(/compression-ratio limit/);
  });

  it("rejects encrypted entries before decompression", () => {
    const archive = zipSync({ "data.csv": strToU8("data") });
    const local = findSignature(archive, 0x04034b50);
    const central = findSignature(archive, 0x02014b50);
    const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
    view.setUint16(local + 6, view.getUint16(local + 6, true) | 0x0001, true);
    view.setUint16(central + 8, view.getUint16(central + 8, true) | 0x0001, true);
    expect(() => extractZipEntries(archive)).toThrow(/encrypted/);
  });

  it("rejects symbolic links and special filesystem entries", () => {
    const archive = zipSync({ "link.csv": strToU8("data") });
    const central = findSignature(archive, 0x02014b50);
    new DataView(archive.buffer, archive.byteOffset, archive.byteLength)
      .setUint32(central + 38, 0xa0000000, true);
    expect(() => extractZipEntries(archive)).toThrow(/symbolic links and special files/);
  });

  it("rejects nested archives, duplicate paths and excessive entry counts", () => {
    const nested = zipSync({ "folder/inner.zip": strToU8("PK data") });
    expect(() => extractZipEntries(nested)).toThrow(/Nested archive/);

    const duplicate = zipSync({
      "a.csv": strToU8("first"),
      "b.csv": strToU8("other"),
    });
    const first = findSignature(duplicate, 0x02014b50);
    const second = findSignature(duplicate, 0x02014b50, first + 46);
    duplicate.set(duplicate.subarray(first + 46, first + 51), second + 46);
    expect(() => extractZipEntries(duplicate)).toThrow(/duplicate entry names/);

    const tooManyEntries: Record<string, Uint8Array> = {};
    for (let index = 0; index <= MAX_ZIP_ENTRIES; index += 1) {
      tooManyEntries[`file-${index}.csv`] = strToU8("x");
    }
    expect(() => extractZipEntries(zipSync(tooManyEntries))).toThrow(/between one and 100 entries/);
  });

  it("rejects malformed or truncated central directories", () => {
    const archive = zipSync({ "data.csv": strToU8("data") });
    expect(() => extractZipEntries(archive.subarray(0, archive.length - 8))).toThrow(ZipIngestionError);
  });
});
