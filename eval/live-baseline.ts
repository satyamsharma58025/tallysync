import { z } from "zod";

export const liveBaselineSchema = z.object({
  version: z.literal(1),
  acceptedAt: z.string().datetime().nullable(),
  templates: z.record(z.string(), z.number().min(0).max(1)),
}).strict();

export interface LiveTemplateMetric {
  template: string;
  f1: number;
}

export function compareLiveBaseline(
  metrics: LiveTemplateMetric[],
  baseline: z.infer<typeof liveBaselineSchema>,
  allowedDrop = 0.02,
) {
  if (!Number.isFinite(allowedDrop) || allowedDrop < 0 || allowedDrop > 1) {
    throw new Error("Allowed accuracy drop must be between zero and one.");
  }
  const regressions = metrics.flatMap((metric) => {
    const accepted = baseline.templates[metric.template];
    return accepted !== undefined && metric.f1 < accepted - allowedDrop
      ? [{ template: metric.template, accepted, current: metric.f1 }]
      : [];
  });
  const unbaselined = metrics
    .filter((metric) => baseline.templates[metric.template] === undefined)
    .map((metric) => metric.template);
  return { regressions, unbaselined };
}
