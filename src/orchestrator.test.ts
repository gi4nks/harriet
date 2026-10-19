import { describe, it, expect } from "vitest";
import { Orchestrator, LlmProposal } from "./orchestrator.js";
import { EventLog } from "./state/event-log.js";
import { EMPTY_BUDGET, BudgetState, Constraint } from "./types.js";
import { buildCompileContext } from "./dsl/compiler.js";
import { ToolMetadata } from "./tools/metadata.js";
import { MemoryStore } from "./memory/memory.js";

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
  toolMetadata?: ToolMetadata[];
  tools?: Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>;
  onPlan?: (context: string) => void;
  constraints?: Constraint[];
  memory?: MemoryStore;
}

function makeOrchestrator(proposals: ProposalFn[], opts: MakeOpts = {}) {
  const log = new EventLog();
  const llm = {
    plan: async (context: string) => {
      opts.onPlan?.(context);
      const p = proposals.shift();
      if (!p) throw new Error("no more proposals");
      return p();
    },
  };
  const tools = opts.tools ?? new Map<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>>();
  if (!opts.tools) {
    tools.set("search_flights", async (args) => {
      if (!args.from || args.from !== "LAX") throw new Error("bad args");
      return { flights: [{ number: "AA1" }] };
    });
  }
  const toolMetadata = opts.toolMetadata ?? [flightTool];
  const compileCtx = opts.compileCtx === false ? undefined : buildCompileContext(
    toolMetadata,
    ["destination"],
    (opts.constraints ?? []).map((c) => c.id),
  );
  return new Orchestrator({
    llm,
    log,
    tools,
    budgets: { ...EMPTY_BUDGET, ...opts.budgets },
    compileCtx,
    toolMetadata: new Map(toolMetadata.map((meta) => [meta.name, meta])),
    constraints: opts.constraints,
    memory: opts.memory,
  } as never);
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
      expect(out.intent.reason).toBe("BUDGET_EXHAUSTED");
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

  it("aborts invalid tool args before executor execution", async () => {
    let called = 0;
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
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: 123 } }),
      ],
      {
        budgets: { repairAttemptsRemaining: 0 },
        toolMetadata: [{
          ...flightTool,
          inputSchema: {
            type: "object",
            required: ["from"],
            properties: { from: { type: "string" } },
            additionalProperties: false,
          },
        }],
        tools: new Map([
          ["search_flights", async () => {
            called += 1;
            return { flights: [{ number: "AA1" }] };
          }],
        ]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ABORTED");
    expect(called).toBe(0);
    if (out.status === "ABORTED") {
      expect(out.reason).toBe("repair budget exhausted");
      expect(out.state.failures).toHaveLength(0);
    }
  });

  it("maps tool outputs using metadata produces keys", async () => {
    const weatherTool: ToolMetadata = {
      name: "lookup_weather",
      inputSchema: {},
      outputSchema: {},
      produces: ["lookup_weather.forecast"],
      enables: [],
      idempotent: true,
      policyTags: [],
    };
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "fact_verified", fact: "lookup_weather.forecast" },
            ],
          },
        }),
        async () => ({ type: "tool_call", tool: "lookup_weather", args: {} }),
      ],
      {
        toolMetadata: [weatherTool],
        tools: new Map([
          ["lookup_weather", async () => ({ forecast: "sunny" })],
        ]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    if (out.status === "DONE") {
      expect(out.state.facts["lookup_weather.forecast"]?.value).toBe("sunny");
    }
  });

  it("builds compile context from tool metadata when compileCtx is omitted", async () => {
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
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
      ],
      { compileCtx: false, toolMetadata: [flightTool] },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
  });

  it("retries transient tool failures without spending an extra llm turn", async () => {
    let attempts = 0;
    let llmCalls = 0;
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
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
      ],
      {
        onPlan: () => {
          llmCalls += 1;
        },
        toolMetadata: [{
          ...flightTool,
          inputSchema: {
            type: "object",
            required: ["from"],
            properties: { from: { type: "string" } },
            additionalProperties: false,
          },
          retryPolicy: { maxAttempts: 2, backoffMs: 0 },
        }],
        tools: new Map([
          ["search_flights", async () => {
            attempts += 1;
            if (attempts === 1) throw new Error("503");
            return { flights: [{ number: "AA1" }] };
          }],
        ]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    expect(attempts).toBe(2);
    expect(llmCalls).toBe(2);
    if (out.status === "DONE") {
      expect(out.state.budgets.modelTurnsRemaining).toBe(18);
    }
  });

  it("projects retained memory into the model context", async () => {
    const memory = new MemoryStore();
    memory.put({ id: "decision-1", cls: "DECISION", content: "Use the safe staging endpoint", createdAt: 0, lastAccessedAt: 0 });
    const contexts: string[] = [];
    const o = makeOrchestrator([async () => ({ type: "reply" })], {
      memory,
      budgets: { modelTurnsRemaining: 1 },
      onPlan: (context) => contexts.push(context),
    });
    await o.runTurn({ destination: "LAX" });
    expect(contexts[0]).toContain("Use the safe staging endpoint");
  });

  it("feeds validation feedback into the next repair turn", async () => {
    const contexts: string[] = [];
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
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: 123 } }),
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
      ],
      {
        onPlan: (context) => {
          contexts.push(context);
        },
        toolMetadata: [{
          ...flightTool,
          inputSchema: {
            type: "object",
            required: ["from"],
            properties: { from: { type: "string" } },
            additionalProperties: false,
          },
        }],
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    expect(contexts[2]).toContain("type mismatch");
  });

  it("rejects malformed tool outputs instead of marking them verified", async () => {
    const weatherTool: ToolMetadata = {
      name: "lookup_weather",
      inputSchema: {},
      outputSchema: {
        type: "object",
        required: ["forecast"],
        properties: { forecast: { type: "string" } },
        additionalProperties: false,
      },
      produces: ["lookup_weather.forecast"],
      enables: [],
      idempotent: true,
      policyTags: [],
    };
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "fact_verified", fact: "lookup_weather.forecast" },
            ],
          },
        }),
        async () => ({ type: "tool_call", tool: "lookup_weather", args: {} }),
        async () => ({ type: "reply" }),
      ],
      {
        budgets: { modelTurnsRemaining: 3 },
        toolMetadata: [weatherTool],
        tools: new Map([
          ["lookup_weather", async () => ({ weather: "sunny" })],
        ]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    expect(out.state.satisfiedGoals).toHaveLength(0);
    expect(out.state.failures[0]?.type).toBe("SEMANTIC");
  });

  it("recovers once from a transient failure without runaway recovery levels", async () => {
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
        async () => ({ type: "reply" }),
      ],
      { budgets: { modelTurnsRemaining: 4 } },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    expect(out.state.recovery.level).toBe(1);
  });

  it("escalates when the same successful tool call repeats without new information", async () => {
    let llmCalls = 0;
    const entityGoal: LlmProposal = {
      type: "goal_spec",
      spec: {
        predicates: [
          { id: "g1", weight: 1, op: "entity_found", entity: "search_flights", count: 2 },
        ],
      },
    };
    const sameCall = async () => ({ type: "tool_call" as const, tool: "search_flights", args: { from: "LAX" } });
    const o = makeOrchestrator(
      [async () => entityGoal, sameCall, sameCall, sameCall, sameCall, sameCall],
      {
        budgets: { modelTurnsRemaining: 10 },
        onPlan: () => {
          llmCalls += 1;
        },
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("BUDGET_EXHAUSTED");
    }
    expect(llmCalls).toBeLessThan(10);
  });

  it("escalates through the loop breaker when unknown tool failures repeat", async () => {
    const unknownCall = async () => ({ type: "tool_call" as const, tool: "unknown_tool", args: {} });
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
        unknownCall, unknownCall, unknownCall, unknownCall, unknownCall,
      ],
      { budgets: { modelTurnsRemaining: 10, recoveryAttemptsRemaining: 5 } },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("LOOP");
    }
  });

  it("satisfies entity_found goals from metadata-produced facts", async () => {
    const o = makeOrchestrator([
      async () => ({
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "g1", weight: 1, op: "entity_found", entity: "search_flights", count: 1 },
          ],
        },
      }),
      async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
    ]);
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    expect(out.state.satisfiedGoals).toContain("g1");
  });

  it("auto-satisfies fact-bound constraints and evaluates constraint_satisfied goals", async () => {
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "constraint_satisfied", constraint: "must_find_flights" },
            ],
          },
        }),
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
      ],
      {
        constraints: [
          { id: "must_find_flights", description: "flights must be found", satisfied: false, fact: "search_flights.flights" },
        ],
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    if (out.status === "DONE") {
      expect(out.state.satisfiedGoals).toContain("g1");
      expect(out.state.constraints[0]?.satisfied).toBe(true);
    }
  });

  it("maps tool results without produces to a generic result key", async () => {
    const rawTool: ToolMetadata = {
      name: "lookup_weather", inputSchema: {}, outputSchema: {}, produces: [],
      enables: [], idempotent: true, policyTags: [],
    };
    const o = makeOrchestrator(
      [
        async () => ({
          type: "goal_spec",
          spec: {
            predicates: [
              { id: "g1", weight: 1, op: "fact_verified", fact: "lookup_weather.result" },
            ],
          },
        }),
        async () => ({ type: "tool_call", tool: "lookup_weather", args: {} }),
      ],
      {
        toolMetadata: [rawTool],
        tools: new Map([["lookup_weather", async () => ({ temp: 22 })] as const]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    if (out.status === "DONE") {
      expect(out.state.facts["lookup_weather.result"]?.value).toEqual({ temp: 22 });
    }
  });

  it("escalates with NO_ACTION after consecutive non-actionable proposals", async () => {
    const o = makeOrchestrator(
      [
        async () => ({ type: "reply" }),
        async () => ({ type: "reply" }),
        async () => ({ type: "reply" }),
      ],
      { budgets: { modelTurnsRemaining: 10 } },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("NO_ACTION");
      expect(out.state.budgets.modelTurnsRemaining).toBeGreaterThan(0);
    }
  });

  it("escalates when the wall-time budget is exhausted", async () => {
    const o = makeOrchestrator(
      [
        async () => {
          await new Promise((r) => setTimeout(r, 20));
          return { type: "reply" };
        },
        async () => ({ type: "reply" }),
      ],
      { budgets: { modelTurnsRemaining: 5, maxWallTimeMs: 5 } },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("BUDGET_EXHAUSTED");
    }
  });

  it("records traces for every phase of the loop", async () => {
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
    const phases = o["traces"].getAll().map((t) => t.phase);
    expect(phases).toContain("LLM_PROPOSAL");
    expect(phases).toContain("GOAL_SPEC_COMPILED");
    expect(phases).toContain("VALIDATION_OK");
    expect(phases).toContain("TOOL_SUCCEEDED");
    expect(phases).toContain("PROGRESS_EVALUATED");
    expect(phases).toContain("DONE");
  });

  it("records provider-reported token usage and leaves unavailable usage absent", async () => {
    const o = makeOrchestrator([
      async () => ({ type: "reply", usage: { inputTokens: 42, outputTokens: 9 } }),
    ], { budgets: { modelTurnsRemaining: 1 } });
    await o.runTurn({ destination: "LAX" });
    const proposalTrace = o["traces"].getAll().find((trace) => trace.phase === "LLM_PROPOSAL");
    expect(proposalTrace?.model).toMatchObject({ inputTokens: 42, outputTokens: 9 });

    const withoutUsage = makeOrchestrator([async () => ({ type: "reply" })], { budgets: { modelTurnsRemaining: 1 } });
    await withoutUsage.runTurn({ destination: "LAX" });
    const unknownUsage = withoutUsage["traces"].getAll().find((trace) => trace.phase === "LLM_PROPOSAL");
    expect(unknownUsage?.model).not.toHaveProperty("inputTokens");
    expect(unknownUsage?.model).not.toHaveProperty("outputTokens");
  });

  it("invokes the onTurn callback after each progress evaluation", async () => {
    const turns: Array<{ status: string; score: number }> = [];
    let plans = 0;
    let attempts = 0;
    const o2 = new Orchestrator({
      llm: {
        plan: async () => {
          plans += 1;
          if (plans === 1) {
            return { type: "goal_spec" as const, spec: { predicates: [{ id: "g1", weight: 1, op: "fact_verified" as const, fact: "search_flights.flights" }] } };
          }
          return { type: "tool_call" as const, tool: "search_flights", args: { from: "LAX" } };
        },
      },
      log: new EventLog(),
      tools: new Map([["search_flights", async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("503");
        return { flights: [{ number: "AA1" }] };
      }]]),
      toolMetadata: new Map([["search_flights", { ...flightTool }]]),
      budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 6 },
      onTurn: (progress) => turns.push({ status: progress.status, score: progress.score }),
    });
    const out = await o2.runTurn({ destination: "LAX" });
    expect(out.status).toBe("DONE");
    // goal_spec turns do not evaluate progress; failing + succeeding tool turns do.
    expect(turns.length).toBe(2);
    expect(turns.some((t) => t.status === "STRONG_PROGRESS")).toBe(true);
  });

  it("escalates NO_ACTION when the model repeats an identical goal_spec", async () => {
    const sameSpec = {
      type: "goal_spec" as const,
      spec: {
        predicates: [
          { id: "g1", weight: 1, op: "fact_verified" as const, fact: "search_flights.flights" },
        ],
      },
    };
    const o = makeOrchestrator([
      async () => sameSpec,
      async () => sameSpec,
      async () => sameSpec,
      async () => sameSpec,
    ]);
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("NO_ACTION");
      expect(out.intent.purpose).toContain("identical goal_spec");
    }
  });

  it("blocks policy-violating tool calls before execution and escalates after repair budget", async () => {
    let executed = 0;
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
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
        async () => ({ type: "tool_call", tool: "search_flights", args: { from: "LAX" } }),
      ],
      {
        budgets: { repairAttemptsRemaining: 2, modelTurnsRemaining: 8 },
        toolMetadata: [{
          ...flightTool,
          policyCheck: () => ({
            ok: false,
            violations: [{ path: "from", message: "disallowed", expected: "safe arg", actual: "LAX" }],
          }),
        }],
        tools: new Map([[
          "search_flights",
          async () => { executed += 1; return { flights: [] }; },
        ]]),
      },
    );
    const out = await o.runTurn({ destination: "LAX" });
    expect(out.status).toBe("ESCALATED");
    expect(executed).toBe(0);
    if (out.status === "ESCALATED") {
      expect(out.intent.reason).toBe("POLICY_VIOLATION");
    }
  });
});
