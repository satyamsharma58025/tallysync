import { z } from "zod";

const optionalUrl = z.string().url().optional();

export const envSchema = z.object({
  DATABASE_URL: optionalUrl,
  DATABASE_ADMIN_URL: optionalUrl,
  REDIS_URL: optionalUrl,
  S3_ENDPOINT: optionalUrl,
  S3_REGION: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_ACCESS_KEY: z.string().min(1).optional(),
  S3_SECRET_KEY: z.string().min(1).optional(),
  AUTH_SECRET: z.string().min(32).optional(),
  AUTH_URL: optionalUrl,
  AUTH_GOOGLE_ID: z.string().optional(),
  AUTH_GOOGLE_SECRET: z.string().optional(),
  AUTH_MICROSOFT_ID: z.string().optional(),
  AUTH_MICROSOFT_SECRET: z.string().optional(),
  AUTH_MICROSOFT_TENANT_ID: z.string().optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().min(3).optional(),
  INBOUND_EMAIL_DOMAIN: z.string().regex(/^[A-Za-z0-9.-]+$/).optional(),
  INBOUND_EMAIL_WEBHOOK_SECRET: z.string().min(32).optional(),
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SECRET_MASTER_KEY: z.string().min(32).optional(),
  CLAUDE_API_KEY: z.string().optional(),
  CLAUDE_MODEL: z.string().min(1).optional(),
}).superRefine((values, context) => {
  const requirePair = (first: string | undefined, second: string | undefined, firstName: string, secondName: string) => {
    if (Boolean(first) !== Boolean(second)) {
      context.addIssue({
        code: "custom",
        path: [first ? secondName : firstName],
        message: `${firstName} and ${secondName} must be configured together.`,
      });
    }
  };

  requirePair(values.AUTH_GOOGLE_ID, values.AUTH_GOOGLE_SECRET, "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET");
  requirePair(values.AUTH_MICROSOFT_ID, values.AUTH_MICROSOFT_SECRET, "AUTH_MICROSOFT_ID", "AUTH_MICROSOFT_SECRET");
  requirePair(values.SMTP_HOST, values.SMTP_FROM, "SMTP_HOST", "SMTP_FROM");
  requirePair(values.SMTP_USER, values.SMTP_PASSWORD, "SMTP_USER", "SMTP_PASSWORD");
  if (values.CLAMAV_PORT && !values.CLAMAV_HOST) {
    context.addIssue({
      code: "custom",
      path: ["CLAMAV_HOST"],
      message: "CLAMAV_HOST is required when CLAMAV_PORT is configured.",
    });
  }

  const storageSettings = [
    values.S3_ENDPOINT,
    values.S3_REGION,
    values.S3_BUCKET,
    values.S3_ACCESS_KEY,
    values.S3_SECRET_KEY,
  ];
  if (storageSettings.some(Boolean) && storageSettings.some((setting) => !setting)) {
    context.addIssue({
      code: "custom",
      path: ["S3_ENDPOINT"],
      message: "All S3 settings must be configured together.",
    });
  }
  if (values.SMTP_HOST && !values.AUTH_URL) {
    context.addIssue({
      code: "custom",
      path: ["AUTH_URL"],
      message: "AUTH_URL is required when email sign-in is enabled.",
    });
  }
  if (Boolean(values.INBOUND_EMAIL_DOMAIN) !== Boolean(values.INBOUND_EMAIL_WEBHOOK_SECRET)) {
    context.addIssue({
      code: "custom",
      path: [values.INBOUND_EMAIL_DOMAIN ? "INBOUND_EMAIL_WEBHOOK_SECRET" : "INBOUND_EMAIL_DOMAIN"],
      message: "INBOUND_EMAIL_DOMAIN and INBOUND_EMAIL_WEBHOOK_SECRET must be configured together.",
    });
  }
});

export const env = envSchema.parse(process.env);
