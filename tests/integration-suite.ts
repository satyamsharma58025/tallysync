import { describe } from "vitest";

export function integrationSuite(name: string, configured: boolean, suite: () => void) {
  if (process.env.REQUIRE_INTEGRATION_TESTS === "true" && !configured) {
    throw new Error(`Required integration suite "${name}" is missing service configuration.`);
  }
  return configured ? describe(name, suite) : describe.skip(name, suite);
}
