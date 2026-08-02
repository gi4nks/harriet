import { describe, it, expect } from "vitest";
import { parseGoalSpec } from "./goal-spec.js";

describe("parseGoalSpec", () => {
  it("parses a valid spec with known operators", () => {
    const spec = parseGoalSpec({
      predicates: [
        { id: "p1", weight: 0.5, op: "fact_equals", fact: "destination", value: "LAX" },
        { id: "p2", weight: 0.5, op: "fact_verified", fact: "flight.booked" },
      ],
    });
    if ("predicates" in spec) {
      expect(spec.predicates).toHaveLength(2);
    } else {
      throw new Error("expected success");
    }
  });

  it("rejects unknown operator with a structured error", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "hack" }] });
    if ("predicates" in spec) throw new Error("expected failure");
    expect(spec[0]?.message).toMatch(/unknown operator/);
    expect(spec[0]?.actual).toBe("hack");
  });

  it("rejects fact_equals without a scalar value", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "fact_equals", fact: "a" }] });
    if ("predicates" in spec) throw new Error("expected failure");
    expect(spec.some((e) => e.message === "missing required argument")).toBe(true);
  });
});
