import { describe, it, expect } from "vitest";
import { createInitialState } from "../types.js";
import type { ActionRecord, GoalState } from "../types.js";
import { EventLog } from "./event-log.js";
import { StateManager } from "./state-manager.js";

describe("StateManager", () => {
  it("applies user input as explicit facts and logs USER_MESSAGE", () => {
    const log = new EventLog();
    const sm = new StateManager(log);
    const s = createInitialState("e1");
    const next = sm.applyUserInput(s, { destination: { value: "LAX", source: "USER" } });
    expect(next.facts.destination?.value).toBe("LAX");
    expect(next.facts.destination?.source).toBe("USER");
    expect(next.facts.destination?.confidence).toBe("EXPLICIT");
    expect(next.facts.destination?.timestamp).toBeDefined();
    expect(log.getAll()).toHaveLength(1);
    expect(log.getAll()[0]?.type).toBe("USER_MESSAGE");
    expect(s).not.toBe(next);
  });

  it("applies tool result as verified facts", () => {
    const sm = new StateManager(new EventLog());
    const s = createInitialState("e1");
    const next = sm.applyToolResult(s, {
      tool: "search_flights",
      timestamp: "t0",
      facts: {
        "search_flights.flights[0].number": { value: "AA1", source: "TOOL", confidence: "VERIFIED", timestamp: "t0" },
      },
    });
    expect(next.facts["search_flights.flights[0].number"]?.confidence).toBe("VERIFIED");
    expect(next.facts["search_flights.flights[0].number"]?.source).toBe("TOOL");
  });

  it("appends failure records on tool failure", () => {
    const sm = new StateManager(new EventLog());
    const s = createInitialState("e1");
    const next = sm.applyToolFailure(s, {
      id: "f1", type: "TRANSIENT_ERROR", tool: "search_flights",
      signature: "sig", reason: "timeout", timestamp: "t0",
    });
    expect(next.failures).toHaveLength(1);
    expect(next.failures[0]?.type).toBe("TRANSIENT_ERROR");
  });

  it("records progress state", () => {
    const sm = new StateManager(new EventLog());
    const next = sm.recordProgress(createInitialState("e1"), {
      status: "PROGRESS", score: 0.5, components: { flight: 0.5 },
    });
    expect(next.progress.status).toBe("PROGRESS");
    expect(next.progress.score).toBe(0.5);
  });

  it("records last action", () => {
    const sm = new StateManager(new EventLog());
    const action: ActionRecord = { tool: "search_flights", arguments: {}, signature: "sig", timestamp: "t0" };
    const next = sm.recordAction(createInitialState("e1"), action);
    expect(next.lastAction).toBe(action);
  });

  it("sets goal and derives missing goals", () => {
    const sm = new StateManager(new EventLog());
    const goal: GoalState = {
      utility: 1,
      predicates: [
        { id: "p1", weight: 1, signature: "sig1", factRefs: [], evaluate: () => true },
        { id: "p2", weight: 1, signature: "sig2", factRefs: [], evaluate: () => true },
      ],
    };
    const next = sm.setGoal(createInitialState("e1"), goal);
    expect(next.goal).toBe(goal);
    expect(next.missingGoals).toEqual(["p1", "p2"]);
  });

  it("marks a goal satisfied and removes it from missing", () => {
    const sm = new StateManager(new EventLog());
    const goal: GoalState = {
      utility: 1,
      predicates: [
        { id: "p1", weight: 1, signature: "sig1", factRefs: [], evaluate: () => true },
        { id: "p2", weight: 1, signature: "sig2", factRefs: [], evaluate: () => true },
      ],
    };
    const s = sm.setGoal(createInitialState("e1"), goal);
    const next = sm.markGoalSatisfied(s, "p1");
    expect(next.satisfiedGoals).toEqual(["p1"]);
    expect(next.missingGoals).toEqual(["p2"]);
  });

  it("enters recovery and increments level", () => {
    const sm = new StateManager(new EventLog());
    const next = sm.enterRecovery(createInitialState("e1"), "loop detected");
    expect(next.recovery.level).toBe(1);
    expect(next.recovery.reason).toBe("loop detected");
    expect(next.recovery.attemptsRemaining).toBe(1);
  });

  it("seeds constraints and marks them satisfied", () => {
    const log = new EventLog();
    const sm = new StateManager(log);
    const s = sm.seedConstraints(createInitialState("e1"), [
      { id: "c1", description: "cap", satisfied: false },
    ]);
    expect(s.constraints[0]?.satisfied).toBe(false);
    expect(log.getAll().map((e) => e.type)).toContain("CONSTRAINTS_SEEDED");
    const next = sm.markConstraintSatisfied(s, "c1");
    expect(next.constraints[0]?.satisfied).toBe(true);
    expect(log.getAll().map((e) => e.type)).toContain("CONSTRAINT_SATISFIED");
  });
});
