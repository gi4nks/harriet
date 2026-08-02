import { describe, it, expect } from "vitest";
import { Orchestrator, LlmProposal } from "./orchestrator.js";
import { EventLog } from "./state/event-log.js";
import { EMPTY_BUDGET, BudgetState } from "./types.js";
import { buildCompileContext } from "./dsl/compiler.js";
import { ToolMetadata } from "./tools/metadata.js";

const flightTool: ToolMetadata = {
  name: "search_flights",
  inputSchema: {},
  outputSchema: {},
  produces: ["search_flights.flights"],
  enables: [],
  idempotent: true,
  policyTags: [],
};

type ProposalFn = () => Promise<LlmProposal>;

interface MakeOpts {
  budgets?: Partial<BudgetState>;
  compileCtx?: boolean;
}

function makeOrchestrator(proposals: ProposalFn[], opts: MakeOpts = {}) {
  const log = new EventLog();
  const llm = {
    plan: async () => {
      const p = proposals.shift();
      if (!p) throw new Error("no more proposals");
      return p();
    },
  };
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>();
  tools.set("search_flights", async (args) => {
    if (!args.from || args.from !== "LAX") throw new Error("bad args");
    return { flights: [{ number: "AA1" }] };
  });
  const compileCtx = opts.compileCtx === false ? undefined : buildCompileContext([flightTool], ["destination"]);
  return new Orchestrator({ llm, log, tools, budgets: { ...EMPTY_BUDGET, ...opts.budgets }, compileCtx });
}

describe("Orchestrator", () => {
  it("completes a simple task end to end", async () => {
    const o = makeOrchestrator([
      async () => ({
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "g1", weight: 1, op: "fact_verified", fact: "search_flights.flights" },
          ],
        },
      }),
      async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
    ]);
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    if (out.status === "DONE") {
      expect(out.state.satisfiedGoals).toContain("g1");
      expect(out.state.missingGoals).toHaveLength(0);
      expect(out.state.facts["search_flights.flights"]?.confidence).toBe("VERIFIED");
    }
  });

  it("aborts when goal validation cannot be repaired", async () => {
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "fact_verified", fact: "nonexistent.result" },
            ],
          },
        }),
      ],
      { budgets: { repairAttemptsRemaining: 0 }, compileCtx: false },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ABORTED");
    if (out.status === "ABORTED") {
      expect(out.reason).toBe("repair budget exhausted");
      expect(out.state.failures).toHaveLength(0);
    }
  });

  it("escalates when the model turn budget is exhausted", async () => {
    const o = makeOrchestrator([async () => ({ type: "reply" })], { budgets: { modelTurnsRemaining: 1 } });
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent).toEqual({ reason: "budget exhausted" });
      expect(out.state.budgets.modelTurnsRemaining).toBe(0);
    }
  });

  it("enters recovery after regression before later escalation", async () => {
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "fact_verified", fact: "search_flights.flights" },
            ],
          },
        }),
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "SFO" } }),
        async () => ({ type: "reply" }),
      ],
      { budgets: { modelTurnsRemaining: 3 } },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    expect(out.state.recovery.level).toBeGreaterThan(0);
    expect(out.state.recovery.reason).toBe("verified state regressed; preserve known facts");
  });
});
