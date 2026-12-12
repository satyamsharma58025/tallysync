export const MAX_TEMPLATE_UPGRADE_F1_DROP = 0.02;

export function templateUpgradeGate(beforeF1: number, afterF1: number) {
  const drop = beforeF1 - afterF1;
  return {
    beforeF1,
    afterF1,
    drop,
    allowed: drop <= MAX_TEMPLATE_UPGRADE_F1_DROP + Number.EPSILON * 8,
  };
}

export function mappingPathsAffected(
  changes: Array<{ path: string; previousPath?: string }>,
  sourcePaths: string[],
) {
  const changedPaths = new Set(changes.flatMap(({ path, previousPath }) =>
    previousPath ? [path, previousPath] : [path],
  ));
  return sourcePaths.filter((path) => changedPaths.has(path));
}
