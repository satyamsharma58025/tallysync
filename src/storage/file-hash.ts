import { sha256 } from "@noble/hashes/sha2.js";

export async function sha256File(file: Blob) {
  const digest = sha256(new Uint8Array(await file.arrayBuffer()));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
