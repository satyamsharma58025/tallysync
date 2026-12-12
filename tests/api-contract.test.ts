import { describe, expect, it } from "vitest";
import { GET as getOpenApiDocument } from "../src/app/api/docs/openapi.json/route";
import { apiKeyScopes } from "../src/api-keys/schemas";

describe("public API OpenAPI contract", () => {
  it("documents every versioned endpoint and supported key scope", async () => {
    const response = await getOpenApiDocument();
    const spec = await response.json() as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, { type?: string }>; securitySchemes: Record<string, unknown> };
    };
    expect(spec.openapi).toBe("3.1.0");
    expect(Object.keys(spec.paths).sort()).toEqual([
      "/deliveries",
      "/deliveries/events",
      "/documents",
      "/documents/upload-url",
      "/documents/{id}",
      "/documents/{id}/complete",
      "/documents/{id}/results",
      "/templates",
    ].sort());
    expect(spec.paths["/documents"]).toHaveProperty("get");
    expect(spec.paths["/documents"]).toHaveProperty("post");
    expect(spec.paths["/documents/{id}/results"]).toHaveProperty("get");
    expect(spec.paths["/deliveries"]).toHaveProperty("get");
    expect(spec.paths["/deliveries/events"]).toHaveProperty("get");
    expect(Object.keys(spec.components.schemas)).toEqual(expect.arrayContaining([
      "CreateApiKey",
      "DocumentList",
      "DocumentResults",
      "DeliveryEvent",
      "ApiProcessingOptions",
    ]));
    const uploadSchema = (spec.paths["/documents"].post as {
      requestBody: { content: { "multipart/form-data": { schema: { properties: Record<string, unknown> } } } };
    }).requestBody.content["multipart/form-data"].schema;
    expect(uploadSchema.properties).toEqual(expect.objectContaining({
      file: expect.any(Object),
      template: expect.any(Object),
      deliver: expect.any(Object),
      callbackUrl: expect.any(Object),
      callbackSecret: expect.any(Object),
    }));
    const completeSchema = (spec.paths["/documents/{id}/complete"].post as {
      requestBody: { content: { "application/json": { schema: { properties: Record<string, unknown> } } } };
    }).requestBody.content["application/json"].schema;
    expect(completeSchema.properties).toEqual(expect.objectContaining({
      template: expect.any(Object),
      deliver: expect.any(Object),
      callbackUrl: expect.any(Object),
      callbackSecret: expect.any(Object),
    }));
    expect(apiKeyScopes).toEqual([
      "documents:write",
      "documents:read",
      "results:read",
      "deliveries:read",
    ]);
  });
});
