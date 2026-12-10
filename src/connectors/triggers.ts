import { and, eq } from "drizzle-orm";
import { withTenant } from "../db";
import { extractionRuns, mappings } from "../db/schema";
import { enqueueDelivery } from "../queue/delivery";

type MappingTarget = {
  id: string;
  connectionId: string;
  version: number;
};

async function loadApprovedRunMappings(tenantId: string, runId: string) {
  return withTenant(tenantId, async (tx) => {
    const [run] = await tx.select({
      id: extractionRuns.id,
      status: extractionRuns.status,
      templateId: extractionRuns.templateId,
      templateVersion: extractionRuns.templateVersion,
    }).from(extractionRuns).where(eq(extractionRuns.id, runId)).limit(1);
    if (!run) return { state: "not_found" as const };
    if (run.status !== "approved") return { state: "not_approved" as const };
    const targets = await tx.select({
      id: mappings.id,
      connectionId: mappings.connectionId,
      version: mappings.version,
    }).from(mappings).where(and(
      eq(mappings.tenantId, tenantId),
      eq(mappings.templateId, run.templateId),
      eq(mappings.templateVersion, run.templateVersion),
      eq(mappings.status, "active"),
    ));
    return { state: "ready" as const, targets };
  });
}

async function enqueueTargets(
  tenantId: string,
  runId: string,
  targets: MappingTarget[],
) {
  const results = await Promise.all(targets.map(async (target) => {
    try {
      const { delivery, enqueued } = await enqueueDelivery(tenantId, {
        runId,
        connectionId: target.connectionId,
        mappingId: target.id,
        mappingVersion: target.version,
      });
      return { connectionId: target.connectionId, deliveryId: delivery.id, enqueued };
    } catch (error) {
      console.error(`Unable to enqueue delivery for connection ${target.connectionId}.`, error);
      return { connectionId: target.connectionId, error: "Unable to enqueue delivery." };
    }
  }));
  return {
    deliveries: results.filter((result): result is Extract<typeof result, { deliveryId: string }> =>
      "deliveryId" in result,
    ),
    errors: results.filter((result): result is Extract<typeof result, { error: string }> =>
      "error" in result,
    ),
  };
}

export async function enqueueApprovedRunDeliveries(
  tenantId: string,
  runId: string,
  connectionId?: string,
) {
  const run = await loadApprovedRunMappings(tenantId, runId);
  if (run.state !== "ready") return run;
  const targets = connectionId
    ? run.targets.filter((target) => target.connectionId === connectionId)
    : run.targets;
  if (connectionId && targets.length === 0) {
    return { state: "mapping_not_found" as const };
  }
  return { state: "ready" as const, ...(await enqueueTargets(tenantId, runId, targets)) };
}

export async function enqueueApprovedRuns(tenantId: string, runIds: string[]) {
  const results = await Promise.all(runIds.map(async (runId) => ({
    runId,
    result: await enqueueApprovedRunDeliveries(tenantId, runId),
  })));
  return results;
}

export async function redeliverApprovedRunsForMapping(
  tenantId: string,
  mappingId: string,
  confirmed: boolean,
) {
  if (!confirmed) return { state: "confirmation_required" as const };
  const mapping = await withTenant(tenantId, async (tx) => {
    const [target] = await tx.select({
      id: mappings.id,
      templateId: mappings.templateId,
      templateVersion: mappings.templateVersion,
      connectionId: mappings.connectionId,
      version: mappings.version,
      status: mappings.status,
    }).from(mappings).where(and(
      eq(mappings.id, mappingId),
      eq(mappings.tenantId, tenantId),
    )).limit(1);
    if (!target || target.status !== "active") return null;
    const runs = await tx.select({ id: extractionRuns.id })
      .from(extractionRuns)
      .where(and(
        eq(extractionRuns.tenantId, tenantId),
        eq(extractionRuns.templateId, target.templateId),
        eq(extractionRuns.templateVersion, target.templateVersion),
        eq(extractionRuns.status, "approved"),
      ))
      .limit(1_000);
    return { target, runs };
  });
  if (!mapping) return { state: "mapping_not_found" as const };
  const results = await Promise.all(mapping.runs.map(async ({ id: runId }) => ({
    runId,
    result: await enqueueTargets(tenantId, runId, [mapping.target]),
  })));
  return { state: "ready" as const, results };
}
