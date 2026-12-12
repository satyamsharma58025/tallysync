import { z } from "zod";
import { uploadMetadataSchema } from "@/storage/upload-validation";

const templateKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);

export const apiProcessingOptionsSchema = z.object({
  template: z.union([z.literal("auto"), templateKey]).optional(),
  deliver: z.boolean().default(false),
  callbackUrl: z.string().url().optional(),
  callbackSecret: z.string().min(32).meta({ writeOnly: true }).optional(),
}).strict().superRefine((options, context) => {
  if ((options.callbackUrl === undefined) !== (options.callbackSecret === undefined)) {
    context.addIssue({
      code: "custom",
      message: "callbackUrl and callbackSecret must be provided together.",
      path: ["callbackUrl"],
    });
  }
  if ((options.deliver || options.callbackUrl) && !options.template) {
    context.addIssue({
      code: "custom",
      message: "A template key or auto classification is required to process an upload.",
      path: ["template"],
    });
  }
  if (options.callbackUrl) {
    const url = new URL(options.callbackUrl);
    if (url.protocol !== "https:" || url.username || url.password) {
      context.addIssue({
        code: "custom",
        message: "Callback URLs must use HTTPS and cannot include credentials.",
        path: ["callbackUrl"],
      });
    }
  }
});

export type ApiProcessingOptions = z.infer<typeof apiProcessingOptionsSchema>;

export function parseApiUploadBody(value: unknown) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { success: false as const };
  }
  const body = value as Record<string, unknown>;
  const allowedFields = new Set([
    "name",
    "contentType",
    "size",
    "sha256",
    "template",
    "deliver",
    "callbackUrl",
    "callbackSecret",
  ]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    return { success: false as const };
  }
  const metadata = uploadMetadataSchema.safeParse({
    name: body.name,
    contentType: body.contentType,
    size: body.size,
    sha256: body.sha256,
  });
  if (!metadata.success) return { success: false as const };
  const options = apiProcessingOptionsSchema.safeParse({
    template: body.template,
    deliver: body.deliver,
    callbackUrl: body.callbackUrl,
    callbackSecret: body.callbackSecret,
  });
  if (!options.success) return { success: false as const };
  return { success: true as const, data: { ...metadata.data, ...options.data } };
}

export function parseMultipartApiProcessingOptions(form: FormData) {
  const deliver = form.get("deliver");
  return apiProcessingOptionsSchema.safeParse({
    template: form.get("template") ?? undefined,
    deliver: deliver === null ? undefined : deliver === "true" ? true : deliver === "false" ? false : deliver,
    callbackUrl: form.get("callbackUrl") ?? undefined,
    callbackSecret: form.get("callbackSecret") ?? undefined,
  });
}
