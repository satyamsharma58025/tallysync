import { randomUUID } from "node:crypto";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { apiKeyErrorResponse, authenticateApiKey } from "@/api-keys/auth";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { uploadMetadataSchema } from "@/storage/upload-validation";

export async function POST(request: Request) {
  try {
    const key = await authenticateApiKey(request, "documents:write");
    const parsed = uploadMetadataSchema.safeParse(await request.json().catch(() => undefined));
    if (!parsed.success) return Response.json({ error: "Invalid file details or unsupported file type." }, { status: 400 });
    const documentId = randomUUID();
    const storageKey = `${key.tenantId}/${documentId}`;
    const storage = await getObjectStorage();
    const uploadUrl = await getSignedUrl(storage.client, new PutObjectCommand({
      Bucket: storage.bucket,
      Key: storageKey,
      ContentType: parsed.data.contentType,
      ContentLength: parsed.data.size,
      Metadata: { sha256: parsed.data.sha256 },
    }), {
      expiresIn: 300,
      signableHeaders: new Set(["content-type"]),
      unhoistableHeaders: new Set(["x-amz-meta-sha256"]),
    });
    return Response.json({
      documentId,
      uploadUrl,
      completeUrl: `/api/v1/documents/${documentId}/complete`,
      method: "PUT",
      headers: { "content-type": parsed.data.contentType, "x-amz-meta-sha256": parsed.data.sha256 },
      expiresIn: 300,
      declaredSize: parsed.data.size,
    }, { status: 201 });
  } catch (error) {
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    return apiKeyErrorResponse(error);
  }
}
