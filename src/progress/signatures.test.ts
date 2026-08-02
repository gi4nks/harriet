import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { parseGoalSpec } from "../dsl/goal-spec.js";
import { compileGoalSpec } from "../dsl/compiler.js";
import { goalUtility } from "./utility.js";
import { failureSignature, strategySignature } from "./signatures.js";

describe("goalUtility", () => {
  it("computes weighted ratio of satisfied predicates", () => {
    const s = createInitialState("e1");
    s.goal = {
      predicates: [
        { id: "a", weight: 1, evaluate: () => true, signature: "s1", factRefs: [] },
        { id: "b", weight: 3, evaluate: () => false, signature: "s2", factRefs: [] },
      ],
      utility: 0,
    };
    expect(goalUtility(s)).toBe(0.25);
  });

  it("returns 0 when there are no predicates", () => {
    const s = createInitialState("e1");
    expect(goalUtility(s)).toBe(0);
  });
});

describe("failureSignature", () => {
  it("normalizes field errors so identical failures collide", () => {
    const a = failureSignature({ id: "1", type: "INVALID_ARGUMENT", tool: "t", signature: "", reason: "r", timestamp: "t0" });
    const b = failureSignature({ id: "2", type: "INVALID_ARGUMENT", tool: "t", signature: "", reason: "r", timestamp: "t9" });
    expect(a).toBe(b);
  });

  it("orders signature fields canonically", () => {
    const a = failureSignature({ id: "1", type: "INVALID_ARGUMENT", tool: "t", signature: "b,c,a", reason: "r", timestamp: "t0" });
    const b = failureSignature({ id: "2", type: "INVALID_ARGUMENT", tool: "t", signature: "a,b,c", reason: "r", timestamp: "t0" });
    expect(a).toBe(b);
  });
});

describe("strategySignature", () => {
  it("is a stable string over goal-dependency predicates", () => {
    const p = { id: "p1", weight: 1, op: "goal_dependency" as const, on: "checkout_done" };
    expect(strategySignature(p)).toBe("goal_dependency::::::checkout_done");
  });

  it("matches predicateSignature from the DSL compiler", async () => {
    const { predicateSignature } = await import("../dsl/compiler.js");
    const p = { id: "p1", weight: 1, op: "fact_equals" as const, fact: "destination", value: "LAX" };
    expect(strategySignature(p)).toBe(predicateSignature(p));
  });
});

describe("goal_dependency semantics", () => {
  it("references a goal id via on, satisfied when that goal is satisfied", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "goal_dependency", on: "checkout_done" }] });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, {
        knownFacts: new Set(),
        toolProduces: new Set(),
        knownEntities: new Set(),
        knownConstraints: new Set(),
      });
      expect(errors).toHaveLength(0);
      expect(predicates[0]?.signature).toBe(strategySignature(spec.predicates[0] as never));
      const s = createInitialState("e1");
      expect(predicates[0]?.evaluate(s)).toBe(false);
      s.satisfiedGoals.push("checkout_done");
      expect(predicates[0]?.evaluate(s)).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });
});
