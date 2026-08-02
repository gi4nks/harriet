import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { fingerprintFact, informationGain, relevantFacts, newVerifiedFacts } from "./fingerprint.js";

describe("informationGain", () => {
  it("returns 0 when the tool repeats identical results", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    prev.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(0);
  });

  it("returns >0 when a new relevant verified fact appears", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(1);
  });

  it("ignores new facts that are not relevant to the goal", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "unrelated" };
    expect(informationGain(prev, next, new Set(["a.b"]))).toBe(0);
  });
});

describe("newVerifiedFacts", () => {
  it("detects facts new by fingerprint", () => {
    const prev = createInitialState("e1");
    const next = createInitialState("e1");
    next.facts["f1"] = { value: { id: 1 }, source: "TOOL", confidence: "VERIFIED", timestamp: "t0", schemaPath: "a.b" };
    expect(newVerifiedFacts(prev, next)).toHaveLength(1);
  });
});

describe("relevantFacts", () => {
  it("collects schemaPaths referenced by goal predicates", () => {
    const s = createInitialState("e1");
    s.goal.predicates = [{ id: "p", weight: 1, evaluate: () => true, signature: "s", factRefs: ["a.b", "hotel"] }];
    const r = relevantFacts(s);
    expect(r.has("a.b")).toBe(true);
    expect(r.has("hotel")).toBe(true);
  });
});
