import { z } from "zod";
import {
  createApiKeySchema,
  publicDeliveryEventSchema,
  publicDocumentListSchema,
  publicDocumentResultSchema,
} from "@/api-keys/schemas";

const schemas = {
  CreateApiKey: z.toJSONSchema(createApiKeySchema),
  DocumentList: z.toJSONSchema(publicDocumentListSchema),
  DocumentResults: z.toJSONSchema(publicDocumentResultSchema),
  DeliveryEvent: z.toJSONSchema(publicDeliveryEventSchema),
};

const spec = {
  openapi: "3.1.0",
  info: {
    title: "TallySync API",
    version: "1.0.0",
    description: "Tenant-scoped document ingestion, status, extraction results and delivery events.",
  },
  servers: [{ url: "/api/v1" }],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "TallySync API key" },
    },
    schemas,
  },
  security: [{ bearerAuth: [] }],
  paths: {
    "/documents": {
      get: {
        summary: "List documents",
        parameters: [
          { in: "query", name: "page", schema: { type: "integer", minimum: 1 } },
          { in: "query", name: "pageSize", schema: { type: "integer", minimum: 1, maximum: 100 } },
          { in: "query", name: "status", schema: { type: "string" } },
        ],
        responses: {
          "200": {
            description: "Documents in the API key's tenant.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/DocumentList" } } },
          },
        },
      },
      post: {
        summary: "Upload a document",
        description: "Multipart upload; MIME type is detected from file bytes. Maximum size is 25 MB.",
        parameters: [{
          in: "header",
          name: "Idempotency-Key",
          required: false,
          schema: { type: "string", minLength: 1, maxLength: 128 },
        }],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                required: ["file"],
                properties: { file: { type: "string", format: "binary" } },
              },
            },
          },
        },
        responses: {
          "201": { description: "Document uploaded." },
          "200": { description: "Duplicate content; existing document returned." },
        },
      },
    },
    "/documents/upload-url": {
      post: {
        summary: "Create a presigned document upload",
        description: "Returns a short-lived URL for a direct PUT to object storage. Call the document complete endpoint after upload.",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: { "201": { description: "Short-lived tenant-prefixed upload URL." } },
      },
    },
    "/documents/{id}": {
      get: {
        summary: "Get document status",
        parameters: [{ in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } }],
        responses: { "200": { description: "Document status." }, "404": { description: "Not found." } },
      },
    },
    "/documents/{id}/complete": {
      post: {
        summary: "Complete a presigned upload",
        description: "Validates size, MIME signature, SHA-256 and configured antivirus before creating the tenant document row.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "contentType", "size", "sha256"],
                properties: {
                  name: { type: "string", maxLength: 255 },
                  contentType: { type: "string" },
                  size: { type: "integer", maximum: 26214400 },
                  sha256: { type: "string", pattern: "^[a-fA-F0-9]{64}$" },
                },
              },
            },
          },
        },
        responses: { "201": { description: "Validated document created." } },
      },
    },
    "/documents/{id}/results": {
      get: {
        summary: "Get extraction results",
        parameters: [
          { in: "path", name: "id", required: true, schema: { type: "string", format: "uuid" } },
          { in: "query", name: "format", schema: { type: "string", enum: ["json", "csv"] } },
        ],
        responses: {
          "200": {
            description: "Latest extraction result as JSON or downloadable CSV.",
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/DocumentResults" } },
              "text/csv": { schema: { type: "string" } },
            },
          },
        },
      },
    },
    "/templates": {
      get: {
        summary: "List enabled templates",
        responses: { "200": { description: "Active system and tenant templates." } },
      },
    },
    "/deliveries": {
      get: {
        summary: "List deliveries",
        parameters: [{ in: "query", name: "status", schema: { type: "string" } }],
        responses: {
          "200": {
            description: "Recent deliveries for the API key's tenant.",
          },
        },
      },
    },
    "/deliveries/events": {
      get: {
        summary: "List delivery attempt events",
        parameters: [{ in: "query", name: "status", schema: { type: "string" } }],
        responses: {
          "200": {
            description: "Recent delivery attempt events.",
            content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/DeliveryEvent" } } } },
          },
        },
      },
    },
  },
};

export async function GET() {
  return Response.json(spec, {
    headers: { "cache-control": "public, max-age=300" },
  });
}
