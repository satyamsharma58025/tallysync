import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents } from "@/db/schema";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { documentIdSchema } from "@/storage/upload-validation";

const memberRoles = ["owner", "admin", "reviewer", "uploader", "viewer"] as const;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await requireRole(...memberRoles);
    const { id } = await params;
    const parsedId = documentIdSchema.safeParse(id);
    if (!parsedId.success) return Response.json({ error: "Document not found." }, { status: 404 });

    const [document] = await withTenant(actor.tenantId, (tx) =>
      tx.select({ name: documents.name, storageKey: documents.storageKey })
        .from(documents)
        .where(eq(documents.id, parsedId.data))
        .limit(1),
    );
    if (!document) return Response.json({ error: "Document not found." }, { status: 404 });

    const { client, bucket } = await getObjectStorage();
    const safeName = document.name.replace(/[\u0000-\u001f\u007f"]/g, "_");
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: document.storageKey,
        ResponseContentDisposition: `attachment; filename="${safeName}"`,
      }),
      { expiresIn: 300 },
    );
    return Response.redirect(url);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to create document download link.", error);
    return Response.json({ error: "Unable to create a document download link." }, { status: 500 });
  }
}
