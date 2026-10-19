import { describe, it, expect } from "vitest";
import { EMPTY_BUDGET } from "../types.js";
import { BudgetManager } from "./budgets.js";

describe("BudgetManager", () => {
  it("spends turn and tool call budgets", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 2, toolCallsRemaining: 3 });
    b.spendTurn();
    b.spendToolCall();
    expect(b.get().modelTurnsRemaining).toBe(1);
    expect(b.get().toolCallsRemaining).toBe(2);
    expect(b.hasCapacity()).toBe(true);
  });

  it("reports no capacity when model turns run out", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 1 });
    b.spendTurn();
    expect(b.hasCapacity()).toBe(false);
  });

  it("short-circuits on repeated failures even with budget remaining", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 10, sameFailureLimit: 3 });
    for (let i = 0; i < 3; i++) b.decrement("sameFailure");
    expect(b.sameFailureExceeded()).toBe(true);
  });

  it("gates capacity on estimated cost remaining", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, modelTurnsRemaining: 5, estimatedCostRemaining: 2 });
    b.spendTurn();
    b.spendToolCall();
    expect(b.get().estimatedCostRemaining).toBe(0);
    expect(b.hasCapacity()).toBe(false);
  });

  it("spends repair and recovery limits and preserves them in an independent clone", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, repairAttemptsRemaining: 2, recoveryAttemptsRemaining: 2 });
    b.spendRepair();
    b.spendRecovery();
    b.decrement("repair");
    b.decrement("recovery");
    b.decrement("sameFailure");
    const clone = b.clone();
    expect(clone.get().repairAttemptsRemaining).toBe(0);
    expect(clone.get().recoveryAttemptsRemaining).toBe(0);
    expect(clone.sameFailureExceeded()).toBe(false);
    clone.decrement("sameFailure");
    expect(clone.sameFailureExceeded()).toBe(false);
    expect(b.sameFailureExceeded()).toBe(false);
  });

  it("clamps nominal cost at zero when turns or tool calls are overspent", () => {
    const b = new BudgetManager({ ...EMPTY_BUDGET, estimatedCostRemaining: 0 });
    b.spendTurn();
    b.spendToolCall();
    expect(b.get().estimatedCostRemaining).toBe(0);
  });
});
