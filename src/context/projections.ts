import { ExecutionState } from "../types.js";

export function projectCurrentState(state: ExecutionState): string {
  const facts = Object.entries(state.facts)
    .map(([k, f]) => `${k}: ${JSON.stringify(f.value)} (${f.confidence})`)
    .join(", ");
  return [
    `facts: { ${facts} }`,
    `satisfied goals: [${state.satisfiedGoals.join(", ")}]`,
    `missing goals: [${state.missingGoals.join(", ")}]`,
    `progress: ${state.progress.status} (${state.progress.score.toFixed(3)})`,
  ].join("\n");
}
