import { describe, it, expect } from "vitest";
import { createInitialState, EMPTY_BUDGET } from "./types.js";

describe("createInitialState", () => {
  it("creates a state with default budgets", () => {
    const s = createInitialState("exec-1");
    expect(s.executionId).toBe("exec-1");
    expect(s.facts).toEqual({});
    expect(s.failures).toEqual([]);
    expect(s.budgets.modelTurnsRemaining).toBe(EMPTY_BUDGET.modelTurnsRemaining);
  });

  it("sets initial progress status to NEUTRAL", () => {
    const s = createInitialState("exec-2");
    expect(s.progress.status).toBe("NEUTRAL");
  });
});
