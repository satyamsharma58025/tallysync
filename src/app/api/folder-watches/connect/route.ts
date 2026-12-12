import { randomBytes } from "node:crypto";
import { z } from "zod";
import { AuthorizationError, requireRole } from "@/auth/authorization";
import { env } from "@/env";
import { getRedisConnection } from "@/queue/connection";
import { createFolderWatchAuthorizationUrl, type FolderWatchProvider } from "@/folder-watches/oauth";

const connectSchema = z.object({
  provider: z.enum(["google_drive", "onedrive"]),
  folderId: z.string().trim().min(1).max(1_024),
  folderName: z.string().trim().min(1).max(240),
  templateKey: z.string().regex(/^(auto|[a-z0-9]+(?:-[a-z0-9]+)*)$/).default("auto"),
  templateVersion: z.number().int().positive().optional(),
}).strict().refine((value) => value.templateKey !== "auto" || value.templateVersion === undefined);

function providerCredentials(provider: FolderWatchProvider) {
  const credentials = provider === "google_drive"
    ? { clientId: env.AUTH_GOOGLE_ID, clientSecret: env.AUTH_GOOGLE_SECRET }
    : { clientId: env.AUTH_MICROSOFT_ID, clientSecret: env.AUTH_MICROSOFT_SECRET };
  if (!credentials.clientId || !credentials.clientSecret) return undefined;
  return { clientId: credentials.clientId, clientSecret: credentials.clientSecret };
}

export async function POST(request: Request) {
  try {
    const actor = await requireRole("owner", "admin");
    const body = await request.json().catch(() => undefined);
    const parsed = connectSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: "Provide a provider, folder, and optional template assignment." }, { status: 400 });
    }
    const credentials = providerCredentials(parsed.data.provider);
    const baseUrl = env.AUTH_URL;
    if (!credentials || !baseUrl) {
      return Response.json({ error: "OAuth client credentials and AUTH_URL must be configured." }, { status: 503 });
    }

    const redirectUri = new URL("/api/folder-watches/callback", baseUrl).toString();
    const state = randomBytes(32).toString("base64url");
    const authorizationUrl = createFolderWatchAuthorizationUrl(
      parsed.data.provider,
      credentials.clientId,
      redirectUri,
      state,
    );
    const stored = await getRedisConnection().set(
      `folder-watch-oauth:${state}`,
      JSON.stringify({
        tenantId: actor.tenantId,
        userId: actor.userId,
        provider: parsed.data.provider,
        folderId: parsed.data.folderId,
        folderName: parsed.data.folderName,
        templateKey: parsed.data.templateKey,
        ...(parsed.data.templateVersion ? { templateVersion: parsed.data.templateVersion } : {}),
      }),
      "EX",
      600,
      "NX",
    );
    if (stored !== "OK") throw new Error("Unable to reserve the folder-watch OAuth state.");
    return Response.json({ authorizationUrl, expiresInSeconds: 600 });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    console.error("Unable to begin folder-watch authorization.", error);
    return Response.json({ error: "Unable to begin folder-watch authorization." }, { status: 500 });
  }
}
