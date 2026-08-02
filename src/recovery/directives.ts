import { ExecutionState } from "../types.js";

export type RecoveryMode = "REPAIR" | "RECOVERY";

export interface RecoveryContext {
  mode: RecoveryMode;
  objective: string;
  currentState: {
    facts: Record<string, unknown>;
    satisfiedGoals: string[];
    missingGoals: string[];
  };
  lastAction?: { tool: string; arguments: Record<string, unknown> };
  failure?: { type: string; signature: string; reason: string };
  progress: { status: string; score: number; changedFacts: string[] };
  directives: string[];
  constraints: { allowedActions: string[]; forbiddenActions: string[] };
  budget: { attemptsRemaining: number; toolCallsRemaining: number };
}

export function buildRecoveryContext(state: ExecutionState, mode: RecoveryMode): RecoveryContext {
  const facts: Record<string, unknown> = {};
  for (const [k, f] of Object.entries(state.facts)) facts[k] = f.value;
  const lastFailure = state.failures[state.failures.length - 1];
  return {
    mode,
    objective: state.goal.specId ?? "unspecified",
    currentState: { facts, satisfiedGoals: [...state.satisfiedGoals], missingGoals: [...state.missingGoals] },
    lastAction: state.lastAction ? { tool: state.lastAction.tool, arguments: state.lastAction.arguments } : undefined,
    failure: lastFailure
      ? { type: lastFailure.type, signature: lastFailure.signature, reason: lastFailure.reason }
      : undefined,
    progress: { status: state.progress.status, score: state.progress.score, changedFacts: [] },
    directives:
      mode === "REPAIR"
        ? ["Fix the failed tool call. Do not repeat the invalid argument.", "Preserve already established facts."]
        : ["The previous strategy is blocked. Switch strategy.", "Preserve known facts. Use an allowed alternative."],
    constraints: { allowedActions: [], forbiddenActions: [] },
    budget: { attemptsRemaining: state.recovery.attemptsRemaining, toolCallsRemaining: state.budgets.toolCallsRemaining },
  };
}
