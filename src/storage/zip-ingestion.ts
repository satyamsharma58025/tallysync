import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import { MAX_UPLOAD_BYTES } from "./upload-constraints";

export const MAX_ZIP_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 100;
export const MAX_ZIP_EXPANDED_BYTES = 100 * 1024 * 1024;
export const MAX_ZIP_COMPRESSION_RATIO = 100;

export class ZipIngestionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipIngestionError";
  }
}

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

interface CentralEntry {
  name: string;
  directory: boolean;
  compressedSize: number;
  expandedSize: number;
  localOffset: number;
}

function readUint16(bytes: Uint8Array, offset: number) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

function readUint32(bytes: Uint8Array, offset: number) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function safeArchivePath(name: string) {
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || name.includes(":")) {
    throw new ZipIngestionError("ZIP contains an unsafe entry path.");
  }
  const directory = name.endsWith("/");
  const segments = name.split("/");
  const checkedSegments = directory ? segments.slice(0, -1) : segments;
  if (!checkedSegments.length || checkedSegments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new ZipIngestionError("ZIP contains an unsafe entry path.");
  }
  const normalized = checkedSegments.join("/");
  return { name: normalized, directory };
}

function readCentralDirectory(bytes: Uint8Array): CentralEntry[] {
  if (bytes.byteLength < 22 || bytes.byteLength > MAX_ZIP_BYTES) {
    throw new ZipIngestionError("ZIP archive must be between 22 bytes and 50 MB.");
  }
  const minimumOffset = Math.max(0, bytes.byteLength - 65_557);
  let endOffset = -1;
  for (let offset = bytes.byteLength - 22; offset >= minimumOffset; offset -= 1) {
    if (readUint32(bytes, offset) === 0x06054b50) {
      endOffset = offset;
      break;
    }
  }
  if (endOffset < 0 || endOffset + 22 > bytes.byteLength) {
    throw new ZipIngestionError("ZIP central directory is missing or invalid.");
  }
  const commentLength = readUint16(bytes, endOffset + 20);
  if (endOffset + 22 + commentLength !== bytes.byteLength) {
    throw new ZipIngestionError("ZIP archive has trailing or truncated data.");
  }
  if (endOffset >= 20 && readUint32(bytes, endOffset - 20) === 0x07064b50) {
    throw new ZipIngestionError("ZIP64 archives are not supported.");
  }
  const diskNumber = readUint16(bytes, endOffset + 4);
  const centralDisk = readUint16(bytes, endOffset + 6);
  const diskEntries = readUint16(bytes, endOffset + 8);
  const entryCount = readUint16(bytes, endOffset + 10);
  const centralSize = readUint32(bytes, endOffset + 12);
  const centralOffset = readUint32(bytes, endOffset + 16);
  if (diskNumber || centralDisk || diskEntries !== entryCount || entryCount === 0xffff
    || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new ZipIngestionError("Multi-volume and ZIP64 archives are not supported.");
  }
  if (!entryCount || entryCount > MAX_ZIP_ENTRIES || centralOffset + centralSize !== endOffset) {
    throw new ZipIngestionError("ZIP must contain between one and 100 entries with a valid central directory.");
  }

  const entries: CentralEntry[] = [];
  const localRanges: Array<{ start: number; end: number }> = [];
  const names = new Set<string>();
  let cursor = centralOffset;
  let totalExpandedSize = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > endOffset || readUint32(bytes, cursor) !== 0x02014b50) {
      throw new ZipIngestionError("ZIP central directory contains an invalid entry.");
    }
    const flags = readUint16(bytes, cursor + 8);
    const method = readUint16(bytes, cursor + 10);
    const compressedSize = readUint32(bytes, cursor + 20);
    const expandedSize = readUint32(bytes, cursor + 24);
    const nameLength = readUint16(bytes, cursor + 28);
    const extraLength = readUint16(bytes, cursor + 30);
    const entryCommentLength = readUint16(bytes, cursor + 32);
    const startDisk = readUint16(bytes, cursor + 34);
    const externalAttributes = readUint32(bytes, cursor + 38);
    const localOffset = readUint32(bytes, cursor + 42);
    const recordLength = 46 + nameLength + extraLength + entryCommentLength;
    if (cursor + recordLength > endOffset || startDisk !== 0
      || (flags & 0x0001) !== 0 || (flags & 0x0040) !== 0
      || ![0, 8].includes(method)) {
      throw new ZipIngestionError("ZIP contains an encrypted or unsupported entry.");
    }
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    let rawName: string;
    try {
      rawName = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
    } catch {
      throw new ZipIngestionError("ZIP entry names must use valid UTF-8.");
    }
    if (!(flags & 0x0800) && /[^\x00-\x7f]/.test(rawName)) {
      throw new ZipIngestionError("ZIP entry names must use UTF-8 encoding.");
    }
    const safePath = safeArchivePath(rawName);
    if (!safePath.directory && /\.(?:zip|7z|rar|tar|gz|bz2|xz|tgz)$/i.test(safePath.name)) {
      throw new ZipIngestionError("Nested archive entries are not supported.");
    }
    const collisionKey = safePath.name.toLocaleLowerCase("en-US");
    if (names.has(collisionKey)) throw new ZipIngestionError("ZIP contains duplicate entry names.");
    names.add(collisionKey);
    const unixMode = externalAttributes >>> 16;
    const fileType = unixMode & 0xf000;
    if (fileType === 0xa000 || (fileType && fileType !== 0x8000 && fileType !== 0x4000)) {
      throw new ZipIngestionError("ZIP symbolic links and special files are not allowed.");
    }
    if (!safePath.directory) {
      if (expandedSize > MAX_UPLOAD_BYTES || expandedSize > Math.max(compressedSize, 1) * MAX_ZIP_COMPRESSION_RATIO) {
        throw new ZipIngestionError("ZIP entry exceeds the per-file size or compression-ratio limit.");
      }
      totalExpandedSize += expandedSize;
      if (totalExpandedSize > MAX_ZIP_EXPANDED_BYTES) {
        throw new ZipIngestionError("ZIP expands beyond the 100 MB total limit.");
      }
    } else if (expandedSize !== 0) {
      throw new ZipIngestionError("ZIP directory entries cannot contain data.");
    }

    if (localOffset + 30 > centralOffset || readUint32(bytes, localOffset) !== 0x04034b50) {
      throw new ZipIngestionError("ZIP local entry header is invalid.");
    }
    const localNameLength = readUint16(bytes, localOffset + 26);
    const localExtraLength = readUint16(bytes, localOffset + 28);
    const localFlags = readUint16(bytes, localOffset + 6);
    const localMethod = readUint16(bytes, localOffset + 8);
    const localCompressedSize = readUint32(bytes, localOffset + 18);
    const localExpandedSize = readUint32(bytes, localOffset + 22);
    const localNameStart = localOffset + 30;
    const localDataStart = localNameStart + localNameLength + localExtraLength;
    if (localDataStart + compressedSize > centralOffset
      || localNameLength !== nameLength
      || localFlags !== flags
      || localMethod !== method
      || (!(flags & 0x0008)
        && (localCompressedSize !== compressedSize || localExpandedSize !== expandedSize))
      || ((flags & 0x0008) !== 0
        && ((localCompressedSize !== 0 && localCompressedSize !== compressedSize)
          || (localExpandedSize !== 0 && localExpandedSize !== expandedSize)))
      || !bytes.subarray(localNameStart, localNameStart + localNameLength).every((byte, byteIndex) => byte === nameBytes[byteIndex])) {
      throw new ZipIngestionError("ZIP local entry does not match its central directory.");
    }
    localRanges.push({ start: localOffset, end: localDataStart + compressedSize });
    entries.push({
      name: safePath.directory ? `${safePath.name}/` : safePath.name,
      directory: safePath.directory,
      compressedSize,
      expandedSize,
      localOffset,
    });
    cursor += recordLength;
  }
  if (cursor !== endOffset) throw new ZipIngestionError("ZIP central directory size is inconsistent.");
  localRanges.sort((left, right) => left.start - right.start);
  for (let index = 1; index < localRanges.length; index += 1) {
    const previous = localRanges[index - 1];
    const current = localRanges[index];
    if (previous && current && current.start < previous.end) {
      throw new ZipIngestionError("ZIP entries overlap in the local data area.");
    }
  }
  return entries;
}

export function extractZipEntries(bytes: Uint8Array): ZipEntry[] {
  const expectedEntries = readCentralDirectory(bytes);
  const files = new Map(expectedEntries.filter((entry) => !entry.directory).map((entry) => [entry.name, entry]));
  const results = new Map<string, Uint8Array>();
  let totalActualSize = 0;
  let failure: Error | undefined;
  const unzip = new Unzip((file) => {
    if (file.name.endsWith("/")) {
      file.start();
      return;
    }
    const expected = files.get(file.name);
    if (!expected || results.has(file.name)) {
      failure = new ZipIngestionError("ZIP entries do not match the validated central directory.");
      file.terminate();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, chunk, final) => {
      if (error) {
        failure = new ZipIngestionError("ZIP entry could not be decompressed.");
        return;
      }
      size += chunk.byteLength;
      totalActualSize += chunk.byteLength;
      if (size > MAX_UPLOAD_BYTES || totalActualSize > MAX_ZIP_EXPANDED_BYTES) {
        failure = new ZipIngestionError("ZIP expanded beyond the configured size limits.");
        file.terminate();
        return;
      }
      if (chunk.byteLength) chunks.push(chunk);
      if (final) {
        if (size !== expected.expandedSize) {
          failure = new ZipIngestionError("ZIP entry size does not match its directory record.");
          return;
        }
        const output = new Uint8Array(size);
        let offset = 0;
        for (const part of chunks) {
          output.set(part, offset);
          offset += part.byteLength;
        }
        results.set(file.name, output);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  try {
    unzip.push(bytes, true);
  } catch {
    throw new ZipIngestionError("ZIP archive is malformed or corrupt.");
  }
  if (failure) throw failure;
  if (results.size !== files.size) throw new ZipIngestionError("ZIP archive is incomplete or unsupported.");
  return [...results].map(([name, data]) => ({ name, bytes: data }));
}
