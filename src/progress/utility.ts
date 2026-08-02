import { ExecutionState } from "../types.js";

export function goalUtility(state: ExecutionState): number {
  const predicates = state.goal.predicates;
  const total = predicates.reduce((s, p) => s + p.weight, 0);
  if (total === 0) return 0;
  const satisfied = predicates.filter((p) => p.evaluate(state)).reduce((s, p) => s + p.weight, 0);
  return satisfied / total;
}
