import type { MappingRule } from "./mapping-rules";

export interface MappingRuleDiff {
  destinationPath: string;
  type: "added" | "removed" | "changed";
  before?: MappingRule;
  after?: MappingRule;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => (
      `${JSON.stringify(key)}:${stableSerialize(child)}`
    )).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

export function diffMappingRules(before: MappingRule[], after: MappingRule[]): MappingRuleDiff[] {
  const beforeByDestination = new Map(before.map((rule) => [rule.destinationPath, rule]));
  const afterByDestination = new Map(after.map((rule) => [rule.destinationPath, rule]));
  const destinations = [...new Set([
    ...beforeByDestination.keys(),
    ...afterByDestination.keys(),
  ])].sort();

  const differences: MappingRuleDiff[] = [];
  for (const destinationPath of destinations) {
    const beforeRule = beforeByDestination.get(destinationPath);
    const afterRule = afterByDestination.get(destinationPath);
    if (!beforeRule && afterRule) {
      differences.push({ destinationPath, type: "added", after: afterRule });
    } else if (beforeRule && !afterRule) {
      differences.push({ destinationPath, type: "removed", before: beforeRule });
    } else if (beforeRule && afterRule && stableSerialize(beforeRule) !== stableSerialize(afterRule)) {
      differences.push({ destinationPath, type: "changed", before: beforeRule, after: afterRule });
    }
  }
  return differences;
}
