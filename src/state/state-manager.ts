import type { ExecutionState, Fact, FailureRecord, ActionRecord, GoalState, ProgressState, Constraint } from "../types.js";
import { EventLog, HarnessEventType } from "./event-log.js";

export interface ToolResult {
  tool: string;
  timestamp: string;
  facts: Record<string, Fact>;
}

export interface UserFact {
  value: unknown;
  source?: Fact["source"];
  confidence?: Fact["confidence"];
  schemaPath?: string;
  expiresAt?: string;
}

function deepClone<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((v) => deepClone(v)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = deepClone(v);
  }
  return out as unknown as T;
}

export class StateManager {
  constructor(private log: EventLog) {}

  private transition(state: ExecutionState, type: HarnessEventType, mutation: (s: ExecutionState) => void): ExecutionState {
    const next: ExecutionState = deepClone(state);
    mutation(next);
    this.log.append(state.executionId, type, { type });
    return next;
  }

  applyUserInput(state: ExecutionState, facts: Record<string, UserFact>): ExecutionState {
    return this.transition(state, "USER_MESSAGE", (s) => {
      for (const [key, f] of Object.entries(facts)) {
        s.facts[key] = {
          ...f,
          source: f.source ?? "USER",
          confidence: f.confidence ?? "EXPLICIT",
          timestamp: new Date().toISOString(),
        } as Fact;
      }
    });
  }

  applyToolResult(state: ExecutionState, result: ToolResult): ExecutionState {
    return this.transition(state, "TOOL_SUCCEEDED", (s) => {
      for (const [key, fact] of Object.entries(result.facts)) {
        s.facts[key] = { ...fact, source: "TOOL", confidence: "VERIFIED" };
      }
    });
  }

  applyToolFailure(state: ExecutionState, failure: FailureRecord): ExecutionState {
    return this.transition(state, "TOOL_FAILED", (s) => {
      s.failures.push(failure);
    });
  }

  recordProgress(state: ExecutionState, progress: ProgressState): ExecutionState {
    return this.transition(state, "PROGRESS_EVALUATED", (s) => {
      s.progress = progress;
    });
  }

  recordAction(state: ExecutionState, action: ActionRecord): ExecutionState {
    return this.transition(state, "ACTION_VALIDATED", (s) => {
      s.lastAction = action;
    });
  }

  setGoal(state: ExecutionState, goal: GoalState): ExecutionState {
    return this.transition(state, "GOAL_SPEC_COMPILED", (s) => {
      s.goal = goal;
      s.missingGoals = goal.predicates.map((p) => p.id);
    });
  }

  seedConstraints(state: ExecutionState, constraints: Constraint[]): ExecutionState {
    return this.transition(state, "CONSTRAINTS_SEEDED", (s) => {
      s.constraints = constraints.map((c) => ({ ...c, satisfied: !!c.satisfied }));
    });
  }

  markConstraintSatisfied(state: ExecutionState, id: string): ExecutionState {
    return this.transition(state, "CONSTRAINT_SATISFIED", (s) => {
      const c = s.constraints.find((x) => x.id === id);
      if (c) c.satisfied = true;
    });
  }

  markGoalSatisfied(state: ExecutionState, predicateId: string): ExecutionState {
    return this.transition(state, "PROGRESS_EVALUATED", (s) => {
      if (!s.satisfiedGoals.includes(predicateId)) s.satisfiedGoals.push(predicateId);
      s.missingGoals = s.missingGoals.filter((id) => id !== predicateId);
    });
  }

  enterRecovery(state: ExecutionState, reason: string): ExecutionState {
    return this.transition(state, "RECOVERY_ENTERED", (s) => {
      s.recovery.level += 1;
      s.recovery.reason = reason;
      s.recovery.attemptsRemaining = Math.max(0, s.recovery.attemptsRemaining - 1);
    });
  }
}
