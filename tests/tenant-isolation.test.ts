import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { getDatabase, withTenant } from "../src/db";
import { activateMappingVersion, saveMappingVersion } from "../src/connectors/mapping-store";
import { integrationSuite } from "./integration-suite";
import {
  auditEvents,
  connections,
  deliveries,
  deliveryEvents,
  documents,
  extractedFields,
  extractionRuns,
  lookupEntries,
  lookupTables,
  memberships,
  mappings,
  reviews,
  tenantDataKeys,
  templateExamples,
  templates,
} from "../src/db/schema";

const appUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;
const integration = Boolean(appUrl && adminUrl);
const owner = integration ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantA = randomUUID();
const tenantB = randomUUID();
const docA = randomUUID();
const docB = randomUUID();
const childDocA = randomUUID();
const childDocB = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const templateA = randomUUID();
const templateB = randomUUID();
const exampleA = randomUUID();
const exampleB = randomUUID();
const runA = randomUUID();
const runB = randomUUID();
const fieldA = randomUUID();
const fieldB = randomUUID();
const reviewA = randomUUID();
const reviewB = randomUUID();
const auditA = randomUUID();
const auditB = randomUUID();
const connectionA = randomUUID();
const connectionB = randomUUID();
const mappingA = randomUUID();
const mappingB = randomUUID();
const deliveryA = randomUUID();
const deliveryB = randomUUID();
const deliveryEventA = randomUUID();
const deliveryEventB = randomUUID();
const lookupTableA = randomUUID();
const lookupTableB = randomUUID();
const lookupEntryA = randomUUID();
const lookupEntryB = randomUUID();
const uniqueSuffix = randomUUID();
const db = integration ? getDatabase() : undefined;

integrationSuite("PostgreSQL tenant row security", integration, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured");
    await owner`insert into tenants (id, name, slug) values
      (${tenantA}, 'Tenant A', ${`test-a-${uniqueSuffix}`}),
      (${tenantB}, 'Tenant B', ${`test-b-${uniqueSuffix}`})`;
    await owner`insert into users (id, email, default_tenant_id) values
      (${userA}, ${`a-${uniqueSuffix}@example.test`}, ${tenantA}),
      (${userB}, ${`b-${uniqueSuffix}@example.test`}, ${tenantB})`;
    await owner`insert into memberships (user_id, tenant_id, role) values
      (${userA}, ${tenantA}, 'owner'),
      (${userB}, ${tenantB}, 'owner')`;
    await owner`insert into tenant_data_keys (tenant_id, wrapped_key) values
      (${tenantA}, '{"algorithm":"aes-256-gcm","iv":"a","tag":"a","ciphertext":"a"}'::jsonb),
      (${tenantB}, '{"algorithm":"aes-256-gcm","iv":"b","tag":"b","ciphertext":"b"}'::jsonb)`;
    await owner`insert into documents (id, tenant_id, name, status, storage_key, sha256) values
      (${docA}, ${tenantA}, ${`a-${uniqueSuffix}`}, 'uploaded', ${`a/${docA}`}, ${"a".repeat(64)}),
      (${docB}, ${tenantB}, ${`b-${uniqueSuffix}`}, 'uploaded', ${`b/${docB}`}, ${"b".repeat(64)})`;
    await owner`insert into documents
      (id, tenant_id, parent_document_id, page_start, page_end, name, status, storage_key, sha256) values
      (${childDocA}, ${tenantA}, ${docA}, 1, 2, 'a-child', 'uploaded', ${`a/${childDocA}`}, ${"c".repeat(64)}),
      (${childDocB}, ${tenantB}, ${docB}, 1, 2, 'b-child', 'uploaded', ${`b/${childDocB}`}, ${"d".repeat(64)})`;

    await withTenant(tenantA, async (tx) => {
      await tx.insert(templates).values({
        id: templateA,
        tenantId: tenantA,
        key: `test-${uniqueSuffix}`,
        version: 1,
        jsonSchema: { type: "object", properties: { total: { type: "number" } } },
      });
      await tx.insert(templateExamples).values({
        id: exampleA,
        tenantId: tenantA,
        templateId: templateA,
        templateVersion: 1,
        sourceHash: "a".repeat(64),
        sourceText: "Tenant A sample",
        expectedOutput: { total: 10 },
      });
      await tx.insert(extractionRuns).values({
        id: runA,
        tenantId: tenantA,
        documentId: docA,
        templateId: templateA,
        templateVersion: 1,
        provider: "test",
        model: "test",
        promptVersion: "test",
        status: "completed",
      });
      await tx.insert(extractedFields).values({
        id: fieldA,
        tenantId: tenantA,
        runId: runA,
        path: "total",
        value: 10,
      });
      await tx.insert(reviews).values({
        id: reviewA,
        tenantId: tenantA,
        runId: runA,
        reviewer: userA,
        status: "approved",
      });
      await tx.insert(auditEvents).values({
        id: auditA,
        tenantId: tenantA,
        action: "test",
        entityType: "extraction_run",
        entityId: runA,
      });
      await tx.insert(connections).values({
        id: connectionA,
        tenantId: tenantA,
        connectorId: "test",
        name: "Tenant A connector",
      });
      await tx.insert(mappings).values({
        id: mappingA,
        tenantId: tenantA,
        templateId: templateA,
        templateVersion: 1,
        connectionId: connectionA,
        version: 1,
        rules: [],
      });
      await tx.insert(lookupTables).values({
        id: lookupTableA,
        tenantId: tenantA,
        name: `lookup-a-${uniqueSuffix}`,
      });
      await tx.insert(lookupEntries).values({
        id: lookupEntryA,
        tenantId: tenantA,
        lookupTableId: lookupTableA,
        key: "shared",
        value: "tenant-a",
      });
      await tx.insert(deliveries).values({
        id: deliveryA,
        tenantId: tenantA,
        runId: runA,
        connectionId: connectionA,
        mappingId: mappingA,
        mappingVersion: 1,
        idempotencyKey: `tenant-a-${uniqueSuffix}`,
      });
      await tx.insert(deliveryEvents).values({
        id: deliveryEventA,
        tenantId: tenantA,
        deliveryId: deliveryA,
        attempt: 1,
        status: "queued",
      });
    });

    await withTenant(tenantB, async (tx) => {
      await tx.insert(templates).values({
        id: templateB,
        tenantId: tenantB,
        key: `test-${uniqueSuffix}`,
        version: 1,
        jsonSchema: {},
      });
      await tx.insert(templateExamples).values({
        id: exampleB,
        tenantId: tenantB,
        templateId: templateB,
        templateVersion: 1,
        sourceHash: "b".repeat(64),
        sourceText: "Tenant B sample",
        expectedOutput: { total: 20 },
      });
      await tx.insert(extractionRuns).values({
        id: runB,
        tenantId: tenantB,
        documentId: docB,
        templateId: templateB,
        templateVersion: 1,
        provider: "test",
        model: "test",
        promptVersion: "test",
        status: "completed",
      });
      await tx.insert(extractedFields).values({
        id: fieldB,
        tenantId: tenantB,
        runId: runB,
        path: "total",
        value: 20,
      });
      await tx.insert(reviews).values({
        id: reviewB,
        tenantId: tenantB,
        runId: runB,
        reviewer: userB,
        status: "approved",
      });
      await tx.insert(auditEvents).values({
        id: auditB,
        tenantId: tenantB,
        action: "test",
        entityType: "extraction_run",
        entityId: runB,
      });
      await tx.insert(connections).values({
        id: connectionB,
        tenantId: tenantB,
        connectorId: "test",
        name: "Tenant B connector",
      });
      await tx.insert(mappings).values({
        id: mappingB,
        tenantId: tenantB,
        templateId: templateB,
        templateVersion: 1,
        connectionId: connectionB,
        version: 1,
        rules: [],
      });
      await tx.insert(deliveries).values({
        id: deliveryB,
        tenantId: tenantB,
        runId: runB,
        connectionId: connectionB,
        mappingId: mappingB,
        mappingVersion: 1,
        idempotencyKey: `tenant-b-${uniqueSuffix}`,
      });
      await tx.insert(lookupTables).values({
        id: lookupTableB,
        tenantId: tenantB,
        name: `lookup-b-${uniqueSuffix}`,
      });
      await tx.insert(lookupEntries).values({
        id: lookupEntryB,
        tenantId: tenantB,
        lookupTableId: lookupTableB,
        key: "shared",
        value: "tenant-b",
      });
      await tx.insert(deliveryEvents).values({
        id: deliveryEventB,
        tenantId: tenantB,
        deliveryId: deliveryB,
        attempt: 1,
        status: "queued",
      });
    });
  });

  afterAll(async () => {
    if (!owner) return;
    await owner`delete from documents where id in (${docA}, ${docB})`;
    await owner`delete from memberships where user_id in (${userA}, ${userB})`;
    await owner`delete from users where id in (${userA}, ${userB})`;
    await owner`delete from tenants where id in (${tenantA}, ${tenantB})`;
    await owner.end();
    await db?.$client.end();
  });

  it("hides another tenant's rows and prevents update/delete", async () => {
    await withTenant(tenantA, async (tx) => {
      expect(await tx.select().from(documents).where(eq(documents.id, docB))).toHaveLength(0);
      expect(await tx.select().from(documents).where(eq(documents.id, childDocB))).toHaveLength(0);
      expect(await tx.select().from(memberships).where(eq(memberships.userId, userB))).toHaveLength(0);
      expect(await tx.select().from(tenantDataKeys).where(eq(tenantDataKeys.tenantId, tenantB))).toHaveLength(0);
      expect(await tx.select().from(lookupTables).where(eq(lookupTables.id, lookupTableB))).toHaveLength(0);
      expect(await tx.select().from(lookupEntries).where(eq(lookupEntries.id, lookupEntryB))).toHaveLength(0);

      const updated = await tx.update(documents)
        .set({ name: "tampered" })
        .where(eq(documents.id, docB))
        .returning();
      const deleted = await tx.delete(documents).where(eq(documents.id, docB)).returning();

      expect(updated).toHaveLength(0);
      expect(deleted).toHaveLength(0);

      const childJoin = await tx.select({
        childId: documents.id,
        parentId: documents.parentDocumentId,
      }).from(documents)
        .where(eq(documents.id, childDocB));
      expect(childJoin).toHaveLength(0);
    });

    const bStillExists = await withTenant(tenantB, (tx) =>
      tx.select().from(documents).where(eq(documents.id, docB)),
    );
    expect(bStillExists).toHaveLength(1);
    expect(bStillExists[0]?.name).toBe(`b-${uniqueSuffix}`);
    expect(await withTenant(tenantB, (tx) =>
      tx.select().from(documents).where(eq(documents.id, childDocB)),
    )).toMatchObject([{ parentDocumentId: docB, pageStart: 1, pageEnd: 2 }]);
  });

  it("applies tenant filters independently to both sides of joins", async () => {
    await withTenant(tenantA, async (tx) => {
      const visible = await tx.select({ documentId: documents.id, memberId: memberships.userId })
        .from(documents)
        .innerJoin(memberships, and(
          eq(memberships.tenantId, documents.tenantId),
          eq(memberships.userId, userB),
        ));
      expect(visible).toHaveLength(0);
    });
  });

  it("isolates extraction data through reads, mutations, and joins", async () => {
    await withTenant(tenantA, async (tx) => {
      expect(await tx.select().from(templates).where(eq(templates.id, templateB))).toHaveLength(0);
      expect(await tx.select().from(templateExamples).where(eq(templateExamples.id, exampleB))).toHaveLength(0);
      expect(await tx.select().from(extractionRuns).where(eq(extractionRuns.id, runB))).toHaveLength(0);
      expect(await tx.select().from(extractedFields).where(eq(extractedFields.id, fieldB))).toHaveLength(0);
      expect(await tx.select().from(reviews).where(eq(reviews.id, reviewB))).toHaveLength(0);
      expect(await tx.select().from(auditEvents).where(eq(auditEvents.id, auditB))).toHaveLength(0);
      expect(await tx.select().from(connections).where(eq(connections.id, connectionB))).toHaveLength(0);
      expect(await tx.select().from(tenantDataKeys).where(eq(tenantDataKeys.tenantId, tenantB))).toHaveLength(0);
      expect(await tx.select().from(mappings).where(eq(mappings.id, mappingB))).toHaveLength(0);
      expect(await tx.select().from(deliveries).where(eq(deliveries.id, deliveryB))).toHaveLength(0);
      expect(await tx.select().from(deliveryEvents).where(eq(deliveryEvents.id, deliveryEventB))).toHaveLength(0);

      const joined = await tx.select({
        fieldId: extractedFields.id,
        runId: extractionRuns.id,
        documentId: documents.id,
      })
        .from(extractedFields)
        .innerJoin(extractionRuns, eq(extractedFields.runId, extractionRuns.id))
        .innerJoin(documents, eq(extractionRuns.documentId, documents.id))
        .where(eq(extractedFields.id, fieldB));
      expect(joined).toHaveLength(0);
      const exampleJoin = await tx.select({
        exampleId: templateExamples.id,
        templateId: templates.id,
      }).from(templateExamples)
        .innerJoin(templates, eq(templateExamples.templateId, templates.id))
        .where(eq(templateExamples.id, exampleB));
      expect(exampleJoin).toHaveLength(0);

      const deliveryJoin = await tx.select({
        eventId: deliveryEvents.id,
        deliveryId: deliveries.id,
        connectionId: connections.id,
      }).from(deliveryEvents)
        .innerJoin(deliveries, eq(deliveryEvents.deliveryId, deliveries.id))
        .innerJoin(connections, eq(deliveries.connectionId, connections.id))
        .where(eq(deliveryEvents.id, deliveryEventB));
      expect(deliveryJoin).toHaveLength(0);
      const lookupJoin = await tx.select({
        key: lookupEntries.key,
        tableName: lookupTables.name,
      }).from(lookupEntries)
        .innerJoin(lookupTables, and(
          eq(lookupTables.id, lookupEntries.lookupTableId),
          eq(lookupTables.tenantId, lookupEntries.tenantId),
        ))
        .where(eq(lookupEntries.id, lookupEntryB));
      expect(lookupJoin).toHaveLength(0);

      expect(await tx.update(extractionRuns).set({ status: "tampered" })
        .where(eq(extractionRuns.id, runB)).returning()).toHaveLength(0);
      expect(await tx.update(templateExamples).set({ sourceText: "tampered" })
        .where(eq(templateExamples.id, exampleB)).returning()).toHaveLength(0);
      expect(await tx.delete(templateExamples).where(eq(templateExamples.id, exampleB)).returning())
        .toHaveLength(0);
      expect(await tx.delete(extractedFields).where(eq(extractedFields.id, fieldB)).returning())
        .toHaveLength(0);
      expect(await tx.update(connections).set({ name: "tampered" })
        .where(eq(connections.id, connectionB)).returning()).toHaveLength(0);
      expect(await tx.delete(mappings).where(eq(mappings.id, mappingB)).returning()).toHaveLength(0);
      expect(await tx.update(lookupTables).set({ name: "tampered" })
        .where(eq(lookupTables.id, lookupTableB)).returning()).toHaveLength(0);
      expect(await tx.delete(lookupEntries).where(eq(lookupEntries.id, lookupEntryB)).returning())
        .toHaveLength(0);
      expect(await tx.delete(lookupTables).where(eq(lookupTables.id, lookupTableB)).returning())
        .toHaveLength(0);
      expect(await tx.update(lookupEntries).set({ value: "tampered" })
        .where(eq(lookupEntries.id, lookupEntryB)).returning()).toHaveLength(0);
      expect(await tx.update(deliveries).set({ status: "dead" })
        .where(eq(deliveries.id, deliveryB)).returning()).toHaveLength(0);
    });

    await expect(withTenant(tenantA, (tx) =>
      tx.update(auditEvents).set({ action: "tampered" }).where(eq(auditEvents.id, auditB)),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.delete(auditEvents).where(eq(auditEvents.id, auditB)),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.update(deliveryEvents).set({ status: "tampered" }).where(eq(deliveryEvents.id, deliveryEventB)),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.delete(deliveryEvents).where(eq(deliveryEvents.id, deliveryEventB)),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.insert(deliveries).values({
        tenantId: tenantA,
        runId: runA,
        connectionId: connectionA,
        mappingId: mappingB,
        mappingVersion: 1,
        idempotencyKey: `cross-tenant-${uniqueSuffix}`,
      }),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.insert(lookupEntries).values({
        tenantId: tenantA,
        lookupTableId: lookupTableB,
        key: "cross-tenant",
        value: "not-visible",
      }),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.insert(templateExamples).values({
        tenantId: tenantA,
        templateId: templateB,
        templateVersion: 1,
        sourceHash: "c".repeat(64),
        sourceText: "cross-tenant",
        expectedOutput: {},
      }),
    )).rejects.toThrow();
    await expect(withTenant(tenantA, (tx) =>
      tx.insert(documents).values({
        tenantId: tenantA,
        parentDocumentId: docB,
        pageStart: 1,
        pageEnd: 1,
        name: "cross-tenant-child",
        status: "uploaded",
        storageKey: `${tenantA}/cross-tenant-child`,
        sha256: "e".repeat(64),
      }),
    )).rejects.toThrow();

    const bStillExists = await withTenant(tenantB, (tx) =>
      tx.select({
        field: extractedFields.id,
        connection: connections.id,
        mapping: mappings.id,
        delivery: deliveries.id,
        event: deliveryEvents.id,
      })
        .from(extractedFields)
        .innerJoin(connections, eq(connections.tenantId, extractedFields.tenantId))
        .innerJoin(mappings, eq(mappings.connectionId, connections.id))
        .innerJoin(deliveries, eq(deliveries.mappingId, mappings.id))
        .innerJoin(deliveryEvents, eq(deliveryEvents.deliveryId, deliveries.id))
        .where(eq(extractedFields.id, fieldB)),
    );
    expect(bStillExists).toHaveLength(1);
    expect(await withTenant(tenantB, (tx) =>
      tx.select().from(extractedFields).where(eq(extractedFields.id, fieldB)),
    )).toMatchObject([{ value: 20 }]);
    expect(await withTenant(tenantB, (tx) =>
      tx.select().from(lookupEntries).where(eq(lookupEntries.id, lookupEntryB)),
    )).toMatchObject([{ value: "tenant-b" }]);
    expect(await withTenant(tenantB, (tx) =>
      tx.select().from(templateExamples).where(eq(templateExamples.id, exampleB)),
    )).toMatchObject([{ sourceText: "Tenant B sample" }]);
  });

  it("creates mapping versions only for tenant-owned connections and visible templates", async () => {
    const result = await saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{
        sourcePath: "total",
        destinationPath: "amount",
        transform: { type: "identity" },
      }],
    });
    expect(result.state).toBe("saved");
    if (result.state === "saved") expect(result.mapping.version).toBe(2);

    await expect(saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{
        sourcePath: "total",
        destinationPath: "mapped",
        transform: { type: "lookup", tableId: lookupTableA, defaultValue: "unknown" },
      }],
    })).resolves.toMatchObject({ state: "saved" });
    await expect(saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{
        sourcePath: "total",
        destinationPath: "mapped",
        transform: { type: "lookup", tableId: lookupTableB, defaultValue: "unknown" },
      }],
    })).resolves.toMatchObject({ state: "lookup_table_not_found" });

    await expect(saveMappingVersion(tenantA, {
      connectionId: connectionB,
      templateId: templateA,
      templateVersion: 1,
      rules: [],
    })).resolves.toMatchObject({ state: "connection_not_found" });
    await expect(saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateB,
      templateVersion: 1,
      rules: [],
    })).resolves.toMatchObject({ state: "template_not_found" });
    await expect(saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{
        sourcePath: "unknown",
        destinationPath: "amount",
        transform: { type: "identity" },
      }],
    })).resolves.toMatchObject({ state: "invalid_source_path" });
  });

  it("activates only a mapping owned by the tenant and replaces the previous active version", async () => {
    const first = await saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{ sourcePath: "total", destinationPath: "amount", transform: { type: "identity" } }],
    });
    expect(first.state).toBe("saved");
    if (first.state !== "saved") return;
    await expect(activateMappingVersion(tenantA, userA, connectionA, first.mapping.id))
      .resolves.toMatchObject({ state: "activated" });

    const second = await saveMappingVersion(tenantA, {
      connectionId: connectionA,
      templateId: templateA,
      templateVersion: 1,
      rules: [{
        sourcePath: "total",
        destinationPath: "amount",
        transform: { type: "round", decimals: 0, mode: "round" },
      }],
    });
    expect(second.state).toBe("saved");
    if (second.state !== "saved") return;
    await expect(activateMappingVersion(tenantA, userA, connectionA, second.mapping.id))
      .resolves.toMatchObject({ state: "activated" });

    const active = await withTenant(tenantA, (tx) =>
      tx.select({ id: mappings.id, status: mappings.status })
        .from(mappings)
        .where(and(
          eq(mappings.connectionId, connectionA),
          eq(mappings.templateId, templateA),
          eq(mappings.status, "active"),
        )),
    );
    expect(active).toEqual([{ id: second.mapping.id, status: "active" }]);
    await expect(activateMappingVersion(tenantA, userA, connectionA, mappingB))
      .resolves.toMatchObject({ state: "mapping_not_found" });
  });
});
