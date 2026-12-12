import { z } from "zod";

export const apiKeyScopes = [
  "documents:write",
  "documents:read",
  "results:read",
  "deliveries:read",
] as const;

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopes: z.array(z.enum(apiKeyScopes)).min(1).max(apiKeyScopes.length),
  expiresAt: z.iso.datetime().optional(),
}).strict();

export const publicDocumentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.string(),
  createdAt: z.iso.datetime(),
});

export const publicDocumentListSchema = z.object({
  documents: z.array(publicDocumentSchema),
  pagination: z.object({
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
  }),
});

export const publicDocumentResultSchema = z.object({
  documentId: z.uuid(),
  runId: z.uuid(),
  template: z.string(),
  status: z.string(),
  fields: z.array(z.object({
    path: z.string(),
    value: z.unknown(),
    confidence: z.number().nullable(),
    page: z.number().nullable(),
    sourceText: z.string().nullable(),
  })),
});

export const publicDeliveryEventSchema = z.object({
  deliveryId: z.uuid(),
  status: z.string(),
  attempt: z.number().int(),
  errorCode: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
