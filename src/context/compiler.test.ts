import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import { TokenBudget } from "./token-budget.js";
import { compileContext, projectCurrentState } from "./compiler.js";

describe("TokenBudget", () => {
  it("estimates token count from whitespace", () => {
    const b = new TokenBudget(100);
    const n = b.estimate("hello world foo");
    expect(n).toBeGreaterThan(0);
  });

  it("fits only parts under the budget", () => {
    const b = new TokenBudget(5);
    const kept = b.fits(["policy", "state", "recent turns that are very long"]);
    expect(kept).toContain("policy");
    expect(kept).toContain("state");
    expect(kept).not.toContain("recent turns that are very long");
  });
});

describe("projectCurrentState", () => {
  it("is deterministic and includes facts and goals", () => {
    const s = createInitialState("e1");
    s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
    s.satisfiedGoals = ["g1"];
    s.missingGoals = ["g2"];
    const a = projectCurrentState(s);
    expect(a).toBe(projectCurrentState(s));
    expect(a).toContain("LAX");
    expect(a).toContain("g1");
    expect(a).toContain("g2");
  });
});

describe("compileContext", () => {
  it("includes system policy and state projection", () => {
    const s = createInitialState("e1");
    s.facts.destination = { value: "LAX", source: "USER", confidence: "EXPLICIT", timestamp: "t0" };
    const out = compileContext({
      systemPolicy: "You propose actions only.",
      stateProjection: projectCurrentState(s),
      memory: [],
      recovery: undefined,
      recentTurns: ["user: hi", "assistant: planning"],
    });
    expect(out).toContain("You propose actions only.");
    expect(out).toContain("LAX");
  });

  it("includes recovery directives when a recovery context is given", () => {
    const out = compileContext({
      systemPolicy: "p",
      stateProjection: "s",
      memory: ["remember: x"],
      recovery: {
        mode: "REPAIR",
        objective: "book flight",
        currentState: { facts: {}, satisfiedGoals: [], missingGoals: [] },
        failure: { type: "INVALID_ARGUMENT", signature: "sig", reason: "bad arg" },
        progress: { status: "NEUTRAL", score: 0, changedFacts: [] },
        directives: ["Do not repeat the invalid argument."],
        constraints: { allowedActions: [], forbiddenActions: [] },
        budget: { attemptsRemaining: 2, toolCallsRemaining: 10 },
      },
      recentTurns: ["user: hi"],
    });
    expect(out).toContain("recovery (REPAIR)");
    expect(out).toContain("Do not repeat the invalid argument.");
    expect(out).toContain("remember: x");
  });

  it("prunes conversation parts that exceed the budget", () => {
    const out = compileContext(
      {
        systemPolicy: "p",
        stateProjection: "s",
        memory: [],
        recovery: undefined,
        recentTurns: ["long turn ".repeat(2000)],
      },
      new TokenBudget(3),
    );
    expect(out).toContain("p");
    expect(out).not.toContain("long turn");
  });
});
