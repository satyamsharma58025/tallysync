export interface EvaluationCase {
  id: string;
  document: string;
  expected: unknown;
}

export interface EvaluationPrediction {
  id: string;
  result: unknown;
}

export interface EvaluationMetrics {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flatten(value: unknown, path = ""): Map<string, unknown> {
  if (Array.isArray(value)) {
    return new Map(value.flatMap((item, index) =>
      [...flatten(item, `${path}[${index}]`)],
    ));
  }
  if (isRecord(value)) {
    return new Map(Object.entries(value).flatMap(([key, child]) =>
      [...flatten(child, path ? `${path}.${key}` : key)],
    ));
  }
  return path ? new Map([[path, value]]) : new Map();
}

function sameValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function scoreEvaluation(
  golden: EvaluationCase[],
  predictions: EvaluationPrediction[],
): EvaluationMetrics {
  const expectedById = new Map<string, EvaluationCase>();
  for (const testCase of golden) {
    if (expectedById.has(testCase.id)) throw new Error(`Duplicate golden document id: ${testCase.id}.`);
    expectedById.set(testCase.id, testCase);
  }

  const predictionById = new Map<string, EvaluationPrediction>();
  for (const prediction of predictions) {
    if (predictionById.has(prediction.id)) {
      throw new Error(`Duplicate prediction document id: ${prediction.id}.`);
    }
    predictionById.set(prediction.id, prediction);
  }

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const testCase of golden) {
    const expected = flatten(testCase.expected);
    const actual = flatten(predictionById.get(testCase.id)?.result);
    for (const [path, value] of expected) {
      if (actual.has(path) && sameValue(actual.get(path), value)) {
        truePositives += 1;
      } else {
        falseNegatives += 1;
        if (actual.has(path)) falsePositives += 1;
      }
    }
    for (const path of actual.keys()) {
      if (!expected.has(path)) falsePositives += 1;
    }
  }

  for (const prediction of predictions) {
    if (expectedById.has(prediction.id)) continue;
    falsePositives += flatten(prediction.result).size;
  }

  const precision = truePositives + falsePositives
    ? truePositives / (truePositives + falsePositives)
    : 0;
  const recall = truePositives + falseNegatives
    ? truePositives / (truePositives + falseNegatives)
    : 0;
  const f1 = precision + recall ? 2 * precision * recall / (precision + recall) : 0;
  return { truePositives, falsePositives, falseNegatives, precision, recall, f1 };
}
