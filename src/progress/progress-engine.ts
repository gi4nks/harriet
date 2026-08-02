import { ExecutionState, ProgressState, ProgressStatus } from "../types.js";
import { goalUtility } from "./utility.js";
import { informationGain, relevantFacts } from "./fingerprint.js";
import { failureSignature } from "./signatures.js";

export interface ProgressWeights {
  goal: number; info: number; novelty: number; expected: number;
  constraint: number; regression: number; repetition: number; error: number;
}

export const DEFAULT_WEIGHTS: ProgressWeights = {
  goal: 1, info: 1, novelty: 0.5, expected: 0.5, constraint: 0.5,
  regression: 1, repetition: 1, error: 1,
};

export interface EvaluateOptions {
  weights?: Partial<ProgressWeights>;
}

function novelty(prev: ExecutionState, next: ExecutionState): number {
  const a = next.lastAction?.signature;
  const b = prev.lastAction?.signature;
  return a && a !== b ? 1 : 0;
}

function expectedProgress(next: ExecutionState): number {
  const action = next.lastAction;
  if (!action) return 0;
  const refs = new Set(next.goal.predicates.flatMap((p) => p.factRefs));
  for (const r of refs) {
    if (action.tool && r.startsWith(action.tool)) return 0.5;
  }
  return 0;
}

function constraintProgress(next: ExecutionState): number {
  const satisfied = next.constraints.filter((c) => c.satisfied).length;
  return next.constraints.length === 0 ? 0 : satisfied / next.constraints.length;
}

function regression(prev: ExecutionState, next: ExecutionState): number {
  const nextVerified = new Set(
    Object.entries(next.facts)
      .filter(([, f]) => f.confidence === "VERIFIED")
      .map(([k, f]) => `${k}:${JSON.stringify(f.value)}`),
  );
  const lost = Object.entries(prev.facts)
    .filter(([, f]) => f.confidence === "VERIFIED")
    .filter(([k, f]) => !nextVerified.has(`${k}:${JSON.stringify(f.value)}`)).length;
  return lost > 0 ? 1 : 0;
}

function repetition(prev: ExecutionState, next: ExecutionState): number {
  if (next.failures.length <= 1) return 0;
  const last = next.failures[next.failures.length - 1];
  if (!last) return 0;
  const prevSigs = new Set(prev.failures.map(failureSignature));
  return prevSigs.has(failureSignature(last)) ? 1 : 0;
}

function errorPenalty(prev: ExecutionState, next: ExecutionState): number {
  return next.failures.length > prev.failures.length ? 0.5 : 0;
}

export function evaluateProgress(prev: ExecutionState, next: ExecutionState, opts: EvaluateOptions = {}): ProgressState {
  const w = { ...DEFAULT_WEIGHTS, ...opts.weights };
  const deltaGoal = goalUtility(next) - goalUtility(prev);
  const ig = informationGain(prev, next, relevantFacts(next));
  const noveltyScore = novelty(prev, next);
  const expectedScore = ig > 0 ? expectedProgress(next) : 0;
  const constraintScore = constraintProgress(next);
  const regressionScore = regression(prev, next);
  const repetitionScore = repetition(prev, next);
  const errorScore = errorPenalty(prev, next);

  const score =
    w.goal * deltaGoal +
    w.info * ig +
    w.novelty * noveltyScore +
    w.expected * expectedScore +
    w.constraint * constraintScore -
    w.regression * regressionScore -
    w.repetition * repetitionScore -
    w.error * errorScore;

  let status: ProgressStatus;
  if (repetitionScore > 0) status = "LOOP";
  else if (
    score > -0.05 &&
    score < 0.05 &&
    deltaGoal === 0 &&
    ig === 0 &&
    noveltyScore === 0 &&
    expectedScore === 0 &&
    regressionScore === 0 &&
    errorScore === 0 &&
    prev.lastAction?.signature === next.lastAction?.signature &&
    !!next.lastAction
  ) status = "STAGNATION";
  else if (score >= 0.3) status = "STRONG_PROGRESS";
  else if (score >= 0.05) status = "PROGRESS";
  else if (score > -0.05) status = "NEUTRAL";
  else status = "REGRESSION";

  return {
    status,
    score,
    components: {
      goal: deltaGoal, info: ig, novelty: noveltyScore,
      expected: expectedScore, constraint: constraintScore,
      regression: regressionScore, repetition: repetitionScore, error: errorScore,
    },
  };
}
