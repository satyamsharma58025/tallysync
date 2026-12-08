const modelRates = new Map<string, { input: number; output: number }>([
  ["claude-sonnet-5-5", { input: 2, output: 10 }],
  ["claude-sonnet-5", { input: 2, output: 10 }],
  ["claude-sonnet-4-6", { input: 3, output: 15 }],
  ["claude-sonnet-4-5", { input: 3, output: 15 }],
  ["claude-opus-5-5", { input: 4, output: 20 }],
  ["claude-opus-4-6", { input: 5, output: 25 }],
  ["claude-opus-4-5", { input: 5, output: 25 }],
  ["claude-haiku-5-5", { input: 0.1, output: 0.5 }],
  ["claude-haiku-4-5-20251001", { input: 1, output: 5 }],
]);

export function estimateClaudeCostUsd(model: string, inputTokens: number, outputTokens: number) {
  const rate = modelRates.get(model)
    ?? [...modelRates.entries()].find(([prefix]) => model.startsWith(`${prefix}-`))?.[1];
  if (!rate) throw new Error(`No token pricing is configured for Claude model ${model}.`);
  const adjustedRate = model.startsWith("claude-haiku-5-5") && inputTokens > 100_000
    ? { input: 0.5, output: 2.5 }
    : rate;
  const cost = (inputTokens * adjustedRate.input + outputTokens * adjustedRate.output) / 1_000_000;
  return cost.toFixed(6);
}
