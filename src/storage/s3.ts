import "server-only";
import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { env } from "../env";

export class StorageNotConfiguredError extends Error {
  constructor() {
    super("Object storage is not configured.");
    this.name = "StorageNotConfiguredError";
  }
}

let client: S3Client | undefined;
let bucketSetup: Promise<void> | undefined;

function getClient() {
  if (!env.S3_ENDPOINT || !env.S3_REGION || !env.S3_BUCKET || !env.S3_ACCESS_KEY || !env.S3_SECRET_KEY) {
    throw new StorageNotConfiguredError();
  }

  client ??= new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY,
      secretAccessKey: env.S3_SECRET_KEY,
    },
  });
  return client;
}

async function setupBucket(storage: S3Client, bucket: string) {
  try {
    await storage.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    const responseStatus = typeof error === "object" && error !== null && "$metadata" in error
      && typeof error.$metadata === "object" && error.$metadata !== null
      && "httpStatusCode" in error.$metadata
      ? error.$metadata.httpStatusCode
      : undefined;
    const missingBucket = responseStatus === 404
      || (error instanceof Error && ["NotFound", "NoSuchBucket"].includes(error.name));
    if (!missingBucket) throw error;

    try {
      await storage.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (createError) {
      if (!(createError instanceof Error && createError.name === "BucketAlreadyOwnedByYou")) {
        throw createError;
      }
    }
  }

}

export async function getObjectStorage() {
  const storage = getClient();
  const bucket = env.S3_BUCKET;
  if (!bucket) throw new StorageNotConfiguredError();
  bucketSetup ??= setupBucket(storage, bucket);
  try {
    await bucketSetup;
  } catch (error) {
    bucketSetup = undefined;
    throw error;
  }
  return { client: storage, bucket };
}

export async function checkObjectStorage() {
  const storage = getClient();
  const bucket = env.S3_BUCKET;
  if (!bucket) throw new StorageNotConfiguredError();
  await storage.send(new HeadBucketCommand({ Bucket: bucket }));
}
