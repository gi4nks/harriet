import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { evaluateProgress } from "./progress-engine.js";

function stateWith(goalUtilityVal: number, opts: { newFacts?: boolean; repeated?: boolean; regressed?: boolean } = {}) {
  const s = createInitialState("e1");
  s.goal.predicates = [{ id: "g", weight: 1, evaluate: () => goalUtilityVal >= 1, signature: "g", factRefs: ["a.b"] }];
  s.progress.score = goalUtilityVal;
  if (opts.newFacts) {
    s.facts["f1"] = { value: 1, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
  }
  if (opts.repeated) {
    s.failures.push({ id: "f1", type: "SEMANTIC", tool: "t", signature: "x", reason: "r", timestamp: "t0" });
  }
  if (opts.regressed) {
    s.facts["gone"] = { value: 2, source: "TOOL", confidence: "VERIFIED", timestamp: "t-1", schemaPath: "a.c" };
  }
  return s;
}

describe("evaluateProgress", () => {
  it("scores strong progress when new relevant facts arrive", () => {
    const prev = stateWith(0);
    const next = stateWith(0.5, { newFacts: true });
    const p = evaluateProgress(prev, next);
    expect(p.score).toBeGreaterThan(0.3);
    expect(p.status).toBe("STRONG_PROGRESS");
  });

  it("scores regression when verified state is lost", () => {
    const prev = stateWith(1, { regressed: true });
    const next = stateWith(0);
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("REGRESSION");
  });

  it("produces neutral score for identical states", () => {
    const prev = stateWith(0.5);
    const next = stateWith(0.5);
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("NEUTRAL");
    expect(Math.abs(p.score)).toBeLessThan(0.05);
  });

  it("marks stagnation when the same strategy repeats without progress", () => {
    const prev = stateWith(0.5);
    const next = stateWith(0.5);
    prev.lastAction = { tool: "search_flights", arguments: {}, signature: "search_flights", timestamp: "t0" };
    next.lastAction = { tool: "search_flights", arguments: {}, signature: "search_flights", timestamp: "t1" };
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("STAGNATION");
  });

  it("does not penalize old failures that did not recur this turn", () => {
    const prev = stateWith(0, { repeated: true });
    const next = stateWith(0, { repeated: true });
    const p = evaluateProgress(prev, next);
    expect(p.status).not.toBe("REGRESSION");
  });

  it("marks loop when the same failure signature repeats", () => {
    const prev = stateWith(0, { repeated: true });
    const next = stateWith(0, { repeated: true });
    next.failures.push({ id: "f2", type: "SEMANTIC", tool: "t", signature: "x", reason: "r", timestamp: "t1" });
    const p = evaluateProgress(prev, next);
    expect(p.status).toBe("LOOP");
  });
});
