export const HEALTH_FAILURE_THRESHOLD = 3;

export function evaluateConnectionHealth(
  currentStatus: string,
  currentFailures: number,
  ok: boolean,
) {
  const failures = ok ? 0 : currentFailures + 1;
  const paused = failures >= HEALTH_FAILURE_THRESHOLD;
  return {
    failures,
    status: paused ? "paused" : ok ? "active" : currentStatus,
    shouldNotify: !ok && (failures === 1 || (paused && currentStatus !== "paused")),
  };
}
