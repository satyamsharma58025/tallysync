import { GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { eq } from "drizzle-orm";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { withTenant } from "@/db";
import { documents } from "@/db/schema";
import { AntivirusUnavailableError, getAntivirusScanner, MalwareDetectedError } from "@/storage/antivirus";
import { inspectUploadedFile, UploadInspectionError } from "@/storage/file-inspection";
import { getObjectStorage, StorageNotConfiguredError } from "@/storage/s3";
import { documentIdSchema, uploadMetadataSchema } from "@/storage/upload-validation";

const completeSchema = uploadMetadataSchema;
const uploadRoles = ["owner", "admin", "uploader"] as const;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await requireRole(...uploadRoles);
    const { id } = await params;
    const parsedId = documentIdSchema.safeParse(id);
    if (!parsedId.success) return Response.json({ error: "Invalid upload identifier." }, { status: 400 });

    const parsedBody = await request.json().catch(() => undefined);
    const parsed = completeSchema.safeParse(parsedBody);
    if (!parsed.success) {
      return Response.json({ error: "Invalid file details or unsupported file type." }, { status: 400 });
    }
    const storageKey = `${actor.tenantId}/${parsedId.data}`;
    const { client, bucket } = await getObjectStorage();
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }));
    if (!object.Body || object.ContentLength !== parsed.data.size || object.ContentType !== parsed.data.contentType) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
      return Response.json({ error: "Uploaded file does not match its declared details." }, { status: 400 });
    }

    try {
      const bytes = await object.Body.transformToByteArray();
      await inspectUploadedFile(
        bytes,
        parsed.data.contentType,
        parsed.data.size,
        parsed.data.sha256,
        getAntivirusScanner(),
      );
    } catch (error) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
      if (error instanceof UploadInspectionError || error instanceof MalwareDetectedError) {
        return Response.json({ error: error.message }, { status: 400 });
      }
      if (error instanceof AntivirusUnavailableError) {
        console.error("Antivirus scan could not be completed.", error);
        return Response.json({ error: error.message }, { status: 503 });
      }
      throw error;
    }
    const actualHash = parsed.data.sha256;

    const [existing] = await withTenant(actor.tenantId, (tx) =>
      tx.select({ id: documents.id, name: documents.name, createdAt: documents.createdAt })
        .from(documents)
        .where(eq(documents.sha256, actualHash))
        .limit(1),
    );
    if (existing) {
      if (existing.id !== parsedId.data) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
      }
      return Response.json({ duplicate: existing });
    }

    const [created] = await withTenant(actor.tenantId, async (tx) => {
      const inserted = await tx.insert(documents).values({
        id: parsedId.data,
        tenantId: actor.tenantId,
        name: parsed.data.name,
        status: "uploaded",
        storageKey,
        sha256: actualHash,
        metadata: { contentType: parsed.data.contentType, size: parsed.data.size },
      }).onConflictDoNothing({ target: [documents.tenantId, documents.sha256] })
        .returning({
          id: documents.id,
          name: documents.name,
          status: documents.status,
          createdAt: documents.createdAt,
        });
      if (inserted.length) return inserted;
      return tx.select({
        id: documents.id,
        name: documents.name,
        status: documents.status,
        createdAt: documents.createdAt,
      }).from(documents).where(eq(documents.sha256, actualHash)).limit(1);
    });

    if (!created) throw new Error("Document insert did not return a row.");
    if (created.id !== parsedId.data) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
      return Response.json({ duplicate: created });
    }
    return Response.json({ document: created }, { status: 201 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    if (error instanceof StorageNotConfiguredError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    console.error("Unable to complete document upload.", error);
    return Response.json({ error: "Unable to complete document upload." }, { status: 500 });
  }
}
