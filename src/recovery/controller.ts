import { ExecutionState, ProgressState } from "../types.js";
import { ValidationResult } from "../tools/validator.js";
import { BudgetManager } from "./budgets.js";

export type RecoveryDecision =
  | { type: "CONTINUE" }
  | { type: "REPAIR"; reason: string }
  | { type: "RECOVER"; reason: string }
  | { type: "ESCALATE"; reason: string }
  | { type: "ABORT"; reason: string }
  | { type: "DONE" };

export class RecoveryController {
  constructor(public budgets: BudgetManager) {}

  handleValidationFailure(state: ExecutionState, validation: ValidationResult): RecoveryDecision {
    if (validation.violations.some((v) => v.message === "disallowed")) {
      // POLICY_VIOLATION (SPEC-103): consumes repair budget so a model that keeps
      // proposing the same blocked command escalates instead of looping forever.
      if (this.budgets.get().repairAttemptsRemaining > 0) {
        this.budgets.decrement("repair");
        return { type: "REPAIR", reason: "policy violation requires correction or user confirmation" };
      }
      return { type: "ESCALATE", reason: "policy violation: repair budget exhausted" };
    }
    if (this.budgets.get().repairAttemptsRemaining > 0) {
      this.budgets.decrement("repair");
      return { type: "REPAIR", reason: "invalid arguments; provide structured validation feedback" };
    }
    return { type: "ESCALATE", reason: "repair budget exhausted" };
  }

  decide(state: ExecutionState, progress: ProgressState): RecoveryDecision {
    if (state.missingGoals.length === 0 && state.goal.predicates.length > 0) return { type: "DONE" };
    switch (progress.status) {
      case "STRONG_PROGRESS":
      case "PROGRESS":
      case "NEUTRAL":
        return { type: "CONTINUE" };
      case "REGRESSION": {
        if (this.budgets.get().recoveryAttemptsRemaining > 0) {
          this.budgets.decrement("recovery");
          return { type: "RECOVER", reason: "verified state regressed; preserve known facts" };
        }
        return { type: "ESCALATE", reason: "recovery budget exhausted" };
      }
      case "STAGNATION":
      case "LOOP": {
        if (this.budgets.sameFailureExceeded()) {
          return { type: "ESCALATE", reason: "loop detected: same failure signature repeated" };
        }
        if (this.budgets.get().recoveryAttemptsRemaining > 0) {
          this.budgets.decrement("recovery");
          return { type: "RECOVER", reason: `strategy change after ${progress.status.toLowerCase()}` };
        }
        return { type: "ESCALATE", reason: "recovery budget exhausted" };
      }
      default:
        return { type: "CONTINUE" };
    }
  }
}
