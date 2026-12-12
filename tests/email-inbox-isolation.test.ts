import "dotenv/config";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { withEmailInboxLookup, withTenant } from "../src/db";
import { emailInboxes, inboundEmailEvents } from "../src/db/schema";
import { integrationSuite } from "./integration-suite";

const appUrl = process.env.DATABASE_URL;
const adminUrl = process.env.DATABASE_ADMIN_URL;
const configured = Boolean(appUrl && adminUrl);
const owner = configured ? postgres(adminUrl!, { max: 1 }) : undefined;
const tenantA = randomUUID();
const tenantB = randomUUID();
const inboxA = randomUUID();
const inboxB = randomUUID();
const eventA = randomUUID();
const eventB = randomUUID();
const suffix = randomUUID();
const addressA = `${suffix}.a@inbound.example.test`;
const addressB = `${suffix}.b@inbound.example.test`;

integrationSuite("inbound email tenant row security", configured, () => {
  beforeAll(async () => {
    if (!owner) throw new Error("Admin database client was not configured.");
    await owner`insert into tenants (id, name, slug) values
      (${tenantA}, 'Email tenant A', ${`email-a-${suffix}`}),
      (${tenantB}, 'Email tenant B', ${`email-b-${suffix}`})`;
    await withTenant(tenantA, (tx) => tx.insert(emailInboxes).values({
      id: inboxA,
      tenantId: tenantA,
      address: addressA,
      allowedSenders: ["a@example.test"],
    }));
    await withTenant(tenantB, (tx) => tx.insert(emailInboxes).values({
      id: inboxB,
      tenantId: tenantB,
      address: addressB,
      allowedSenders: ["b@example.test"],
    }));
    await withTenant(tenantA, (tx) => tx.insert(inboundEmailEvents).values({
      id: eventA,
      tenantId: tenantA,
      inboxId: inboxA,
      providerMessageId: `a-${suffix}@example.test`,
      sender: "a@example.test",
      rawStorageKey: `${tenantA}/email/${eventA}`,
      rawSha256: "a".repeat(64),
      status: "processed",
      expiresAt: new Date(Date.now() + 86_400_000),
    }));
    await withTenant(tenantB, (tx) => tx.insert(inboundEmailEvents).values({
      id: eventB,
      tenantId: tenantB,
      inboxId: inboxB,
      providerMessageId: `b-${suffix}@example.test`,
      sender: "b@example.test",
      rawStorageKey: `${tenantB}/email/${eventB}`,
      rawSha256: "b".repeat(64),
      status: "processed",
      expiresAt: new Date(Date.now() + 86_400_000),
    }));
  });

  afterAll(async () => {
    if (owner) {
      await owner`delete from tenants where id in (${tenantA}, ${tenantB})`;
      await owner.end();
    }
  });

  it("isolates inbox lookup, event joins, reads, updates and deletes", async () => {
    expect(await withEmailInboxLookup(addressA, (tx) =>
      tx.select({ id: emailInboxes.id, tenantId: emailInboxes.tenantId }).from(emailInboxes),
    )).toEqual([{ id: inboxA, tenantId: tenantA }]);

    expect(await withTenant(tenantA, (tx) =>
      tx.select({ id: inboundEmailEvents.id, address: emailInboxes.address })
        .from(inboundEmailEvents)
        .innerJoin(emailInboxes, and(
          eq(emailInboxes.id, inboundEmailEvents.inboxId),
          eq(emailInboxes.tenantId, inboundEmailEvents.tenantId),
        )),
    )).toEqual([{ id: eventA, address: addressA }]);

    await withTenant(tenantA, async (tx) => {
      expect(await tx.update(inboundEmailEvents).set({ status: "tampered" })
        .where(eq(inboundEmailEvents.id, eventB)).returning({ id: inboundEmailEvents.id })).toEqual([]);
      expect(await tx.delete(inboundEmailEvents).where(eq(inboundEmailEvents.id, eventB))
        .returning({ id: inboundEmailEvents.id })).toEqual([]);
      expect(await tx.update(emailInboxes).set({ enabled: false })
        .where(eq(emailInboxes.id, inboxB)).returning({ id: emailInboxes.id })).toEqual([]);
      expect(await tx.delete(emailInboxes).where(eq(emailInboxes.id, inboxB))
        .returning({ id: emailInboxes.id })).toEqual([]);
    });

    expect(await withTenant(tenantB, (tx) =>
      tx.select({ id: inboundEmailEvents.id, status: inboundEmailEvents.status })
        .from(inboundEmailEvents).where(eq(inboundEmailEvents.id, eventB)),
    )).toEqual([{ id: eventB, status: "processed" }]);
    const forced = await owner!`
      select relname, relforcerowsecurity as forced
      from pg_class where oid in ('email_inboxes'::regclass, 'inbound_email_events'::regclass)
      order by relname
    `;
    expect(forced).toEqual([
      { relname: "email_inboxes", forced: true },
      { relname: "inbound_email_events", forced: true },
    ]);
  });
});
