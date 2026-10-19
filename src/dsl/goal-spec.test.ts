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

  it("rejects malformed top-level values and malformed predicates without throwing", () => {
    expect(parseGoalSpec(null)).toMatchObject([{ path: "predicates", message: "must be an array" }]);
    expect(parseGoalSpec({ predicates: [null, 3, "bad"] })).toHaveLength(3);
  });

  it("reports missing identifiers, weights, operator arguments, and an invalid count", () => {
    const result = parseGoalSpec({ predicates: [
      { op: "entity_found", id: "entities", weight: 1, entity: "hotel", count: "many" },
      { op: "constraint_satisfied", id: "constraint", weight: 1 },
      { op: "fact_exists", weight: "high", fact: "flight" },
      { op: "goal_dependency", id: "dependency", weight: 1 },
      { op: "fact_verified", id: "verified", weight: 1 },
    ] });
    expect(Array.isArray(result)).toBe(true);
    if (Array.isArray(result)) {
      expect(result.map((error) => error.path)).toContain("predicates[0].count");
      expect(result.map((error) => error.path)).toContain("predicates[1].constraint");
      expect(result.map((error) => error.path)).toContain("predicates[2]");
      expect(result.map((error) => error.path)).toContain("predicates[3].on");
      expect(result.map((error) => error.path)).toContain("predicates[4].fact");
    }
  });
});
