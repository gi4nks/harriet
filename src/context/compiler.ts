import { ExecutionState } from "../types.js";
import { RecoveryContext } from "../recovery/directives.js";
import { TokenBudget } from "./token-budget.js";
import { projectCurrentState } from "./projections.js";

export { projectCurrentState } from "./projections.js";

export interface ContextInputs {
  systemPolicy: string;
  stateProjection: string;
  memory: string[];
  recovery?: RecoveryContext;
  recentTurns: string[];
}

export function compileContext(inputs: ContextInputs, budget = new TokenBudget(4000)): string {
  const recoveryBlock = inputs.recovery
    ? `# recovery (${inputs.recovery.mode})\n` +
      `objective: ${inputs.recovery.objective}\n` +
      `failure: ${JSON.stringify(inputs.recovery.failure)}\n` +
      `directives:\n${inputs.recovery.directives.map((d) => `- ${d}`).join("\n")}\n` +
      `budget: ${JSON.stringify(inputs.recovery.budget)}`
    : "";

  const parts = [
    `# policy\n${inputs.systemPolicy}`,
    `# state\n${inputs.stateProjection}`,
    recoveryBlock ? `# recovery\n${recoveryBlock}` : null,
    inputs.memory.length > 0 ? `# memory\n${inputs.memory.join("\n")}` : null,
    inputs.recentTurns.length > 0 ? `# conversation\n${inputs.recentTurns.join("\n")}` : null,
  ].filter((p): p is string => p !== null);

  return budget.fits(parts).join("\n\n");
}
