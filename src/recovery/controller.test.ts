import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { BudgetManager } from "./budgets.js";
import { RecoveryController } from "./controller.js";
import { buildRecoveryContext } from "./directives.js";

function controller(sameFailureLimit = 3) {
  const budgets = new BudgetManager({
    modelTurnsRemaining: 5, toolCallsRemaining: 5, repairAttemptsRemaining: 2,
    recoveryAttemptsRemaining: 1, maxWallTimeMs: 1000, estimatedCostRemaining: 100, sameFailureLimit,
  });
  return new RecoveryController(budgets);
}

describe("RecoveryController", () => {
  it("continues on progress", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.decide(s, { status: "PROGRESS", score: 0.1, components: {} });
    expect(d.type).toBe("CONTINUE");
  });

  it("recovers on stagnation if budget allows", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.decide(s, { status: "STAGNATION", score: 0, components: {} });
    expect(d.type).toBe("RECOVER");
    expect(c.budgets.get().recoveryAttemptsRemaining).toBe(0);
  });

  it("escalates when recovery budget is exhausted", () => {
    const c = controller();
    const s = createInitialState("e1");
    expect(c.decide(s, { status: "STAGNATION", score: 0, components: {} }).type).toBe("RECOVER");
    const d = c.decide(s, { status: "STAGNATION", score: 0, components: {} });
    expect(d.type).toBe("ESCALATE");
    if (d.type === "ESCALATE") expect(d.reason).toBe("recovery budget exhausted");
  });

  it("escalates when the same failure signature repeats past the limit", () => {
    const c = controller();
    const s = createInitialState("e1");
    for (let i = 0; i < 3; i++) c.budgets.decrement("sameFailure");
    const d = c.decide(s, { status: "LOOP", score: 0, components: {} });
    expect(d.type).toBe("ESCALATE");
    if (d.type === "ESCALATE") expect(d.reason).toBe("loop detected: same failure signature repeated");
  });

  it("recovers on regression if budget allows, escalating when exhausted", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d1 = c.decide(s, { status: "REGRESSION", score: -1, components: {} });
    expect(d1.type).toBe("RECOVER");
    expect(c.budgets.get().recoveryAttemptsRemaining).toBe(0);
    const d2 = c.decide(s, { status: "REGRESSION", score: -1, components: {} });
    expect(d2.type).toBe("ESCALATE");
    if (d2.type === "ESCALATE") expect(d2.reason).toBe("recovery budget exhausted");
  });

  it("rejects a policy violation", () => {
    const c = controller();
    const s = createInitialState("e1");
    const d = c.handleValidationFailure(s, {
      ok: false,
      violations: [{ path: "x", message: "disallowed", expected: "no", actual: "x" }],
    });
    expect(d.type).toBe("REPAIR");
    expect(c.budgets.get().repairAttemptsRemaining).toBe(1);
  });

  it("escalates with POLICY_VIOLATION when the repair budget is exhausted", () => {
    const c = controller();
    const s = createInitialState("e1");
    const violation = {
      ok: false,
      violations: [{ path: "cmd", message: "disallowed", expected: "safe command", actual: "rm -rf x" }],
    };
    expect(c.handleValidationFailure(s, violation).type).toBe("REPAIR");
    expect(c.handleValidationFailure(s, violation).type).toBe("REPAIR");
    const d = c.handleValidationFailure(s, violation);
    expect(d.type).toBe("ESCALATE");
    if (d.type === "ESCALATE") expect(d.reason).toBe("policy violation: repair budget exhausted");
  });
});

describe("buildRecoveryContext", () => {
  it("projects minimal state into a REPAIR context", () => {
    const s = createInitialState("e1");
    s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
    const ctx = buildRecoveryContext(s, "REPAIR");
    expect(ctx.mode).toBe("REPAIR");
    expect(ctx.currentState.facts.destination).toBe("LAX");
    expect(ctx.directives.length).toBeGreaterThan(0);
  });
});
