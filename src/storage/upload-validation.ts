import { z } from "zod";
import { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES } from "./upload-constraints";

export const uploadMetadataSchema = z.object({
  name: z.string().trim().min(1).max(255),
  contentType: z.enum(ALLOWED_UPLOAD_TYPES),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
  sha256: z.string().regex(/^[a-f\d]{64}$/i).transform((value) => value.toLowerCase()),
}).strict();

export const documentIdSchema = z.uuid();

export { ALLOWED_UPLOAD_TYPES, MAX_UPLOAD_BYTES };
