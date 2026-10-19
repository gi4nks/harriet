import { describe, it, expect } from "vitest";
import { TraceRecorder } from "./trace.js";
import { summarizeTraces, replay } from "./replay.js";

describe("TraceRecorder", () => {
  it("records trace events", () => {
    const t = new TraceRecorder();
    t.record({ executionId: "e1", phase: "EXECUTING", timestamp: "t0" });
    expect(t.getAll()).toHaveLength(1);
  });
});

describe("summarizeTraces", () => {
  it("counts model turns and escalations", () => {
    const traces = [
      { executionId: "e1", phase: "LLM_PROPOSAL", timestamp: "t0" },
      {
        executionId: "e1",
        phase: "USER_ESCALATION",
        timestamp: "t1",
        escalation: { type: "USER", intentId: "i1" },
      },
    ];
    const s = summarizeTraces(traces);
    expect(s.modelTurns).toBe(1);
    expect(s.escalations).toBe(1);
  });

  it("summarizes successful tool calls, recoveries, and validation outcomes only", () => {
    const s = summarizeTraces([
      { executionId: "e1", phase: "TOOL", timestamp: "t0", tool: { status: "ok", latencyMs: 1 } },
      { executionId: "e1", phase: "TOOL", timestamp: "t1", tool: { status: "failed", latencyMs: 2 } },
      { executionId: "e1", phase: "RECOVERY", timestamp: "t2", recovery: { level: 1, reason: "retry" } },
      { executionId: "e1", phase: "VALIDATION", timestamp: "t3", validation: { status: "ok", violations: [] } },
      { executionId: "e1", phase: "VALIDATION", timestamp: "t4", validation: { status: "failed", violations: [] } },
    ]);
    expect(s).toMatchObject({ toolCalls: 1, recoveries: 1, repairSuccess: 1 });
  });
});

describe("replay", () => {
  it("invokes the handler for each trace without calling the LLM", () => {
    const calls: string[] = [];
    replay(
      [
        { executionId: "e1", phase: "EXECUTING", timestamp: "t0" },
        { executionId: "e1", phase: "DONE", timestamp: "t1" },
      ],
      (e) => calls.push(e.phase),
    );
    expect(calls).toEqual(["EXECUTING", "DONE"]);
  });
});
