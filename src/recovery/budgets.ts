import { BudgetState } from "../types.js";

export class BudgetManager {
  private state: BudgetState;
  private sameFailureCount = 0;

  constructor(initial: BudgetState) {
    this.state = { ...initial };
  }

  get(): Readonly<BudgetState> {
    return this.state;
  }

  clone(): BudgetManager {
    const c = new BudgetManager({ ...this.state });
    c.sameFailureCount = this.sameFailureCount;
    return c;
  }

  hasCapacity(): boolean {
    return (
      this.state.modelTurnsRemaining > 0 &&
      this.state.toolCallsRemaining > 0 &&
      this.state.maxWallTimeMs > 0 &&
      this.state.estimatedCostRemaining > 0
    );
  }

  spendTurn(): void {
    this.state.modelTurnsRemaining -= 1;
    // Nominal cost accounting (1 unit per LLM turn) until a real pricing model exists.
    this.state.estimatedCostRemaining = Math.max(0, this.state.estimatedCostRemaining - 1);
  }

  spendToolCall(): void {
    this.state.toolCallsRemaining -= 1;
    // Nominal cost accounting (1 unit per tool call) until a real pricing model exists.
    this.state.estimatedCostRemaining = Math.max(0, this.state.estimatedCostRemaining - 1);
  }

  spendRepair(): void {
    this.state.repairAttemptsRemaining -= 1;
  }

  spendRecovery(): void {
    this.state.recoveryAttemptsRemaining -= 1;
  }

  decrement(kind: "sameFailure" | "repair" | "recovery"): void {
    if (kind === "sameFailure") this.sameFailureCount += 1;
    if (kind === "repair") this.state.repairAttemptsRemaining -= 1;
    if (kind === "recovery") this.state.recoveryAttemptsRemaining -= 1;
  }

  sameFailureExceeded(): boolean {
    return this.sameFailureCount >= this.state.sameFailureLimit;
  }
}
