import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { parseGoalSpec } from "./goal-spec.js";
import { compileGoalSpec, buildCompileContext } from "./compiler.js";
import type { ToolMetadata } from "../tools/metadata.js";

function ctx() {
  return {
    knownFacts: new Set(["destination"]),
    toolProduces: new Set(["search_flights.flights", "flight.booked"]),
    knownEntities: new Set(["hotel"]),
    knownConstraints: new Set(["budget_cap"]),
  };
}

describe("compileGoalSpec", () => {
  it("compiles valid spec into pure boolean predicates", () => {
    const spec = parseGoalSpec({
      predicates: [
        { id: "p1", weight: 0.5, op: "fact_equals", fact: "destination", value: "LAX" },
        { id: "p2", weight: 0.5, op: "fact_verified", fact: "flight.booked" },
      ],
    });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, ctx());
      expect(errors).toHaveLength(0);
      expect(predicates).toHaveLength(2);
      const s = createInitialState("e1");
      s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
      expect(predicates[0]?.evaluate(s)).toBe(true);
      expect(predicates[1]?.evaluate(s)).toBe(false);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("reports bind error for unknown fact", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "fact_exists", fact: "ghost" }] });
    if ("predicates" in spec) {
      const { errors } = compileGoalSpec(spec, ctx());
      expect(errors.some((e) => e.message === "unbound fact" && e.actual === "ghost")).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("entity_found counts canonical entities in facts", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "entity_found", entity: "hotel", count: 2 }] });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, ctx());
      expect(errors).toHaveLength(0);
      const s = createInitialState("e1");
      s.facts["hotel:h1"] = { value: "H1", source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "hotel" };
      s.facts["hotel:h2"] = { value: "H2", source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "hotel" };
      expect(predicates[0]?.evaluate(s)).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("binds constraint_satisfied from buildCompileContext constraint ids", () => {
    const spec = parseGoalSpec({ predicates: [{ id: "p1", weight: 1, op: "constraint_satisfied", constraint: "budget_cap" }] });
    if ("predicates" in spec) {
      const { predicates, errors } = compileGoalSpec(spec, buildCompileContext([], [], ["budget_cap"]));
      expect(errors).toHaveLength(0);
      const s = createInitialState("e1");
      s.constraints = [{ id: "budget_cap", description: "cap", satisfied: true }];
      expect(predicates[0]?.evaluate(s)).toBe(true);
    } else {
      throw new Error("expected valid spec");
    }
  });

  it("exposes a generic result key for tools without produces", () => {
    const bare: ToolMetadata = {
      name: "lookup_weather", inputSchema: {}, outputSchema: {}, produces: [],
      enables: [], idempotent: true, policyTags: [],
    };
    const ctx = buildCompileContext([bare], []);
    expect(ctx.toolProduces.has("lookup_weather.result")).toBe(true);
  });
});
