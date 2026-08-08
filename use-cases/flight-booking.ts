/**
 * use-case: flight-booking
 *
 * Demo di un agente LLM per prenotare voli, orchestrato da harness.
 * L’agente riceve un input utente (destinazione + data), propone il goal,
 * chiama search_flights e book_flight in sequenza, con validazione,
 * retry deterministico e recovery.
 *
 * Esegui: npx tsx use-cases/flight-booking.ts
 */

import {
  Orchestrator,
  LlmInterface,
  LlmProposal,
  EventLog,
  ToolMetadata,
  EMPTY_BUDGET,
  RunOutcome,
  ExecutionState,
} from "../src/index.js";

// ── tool: search_flights ──────────────────────────────────────────
const searchFlightsMeta: ToolMetadata = {
  name: "search_flights",
  inputSchema: {
    type: "object",
    required: ["from", "to", "date"],
    properties: {
      from: { type: "string" },
      to: { type: "string" },
      date: { type: "string" },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["flights"],
    properties: { flights: { type: "array" } },
    additionalProperties: false,
  },
  produces: ["search_flights.flights"],
  enables: ["book_flight"],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 0 },
  policyTags: ["read"],
};

async function searchFlightsExecutor(args: Record<string, unknown>) {
  // simula disponibilità via argomenti – fallisce su partenza "ERR"
  if (args.from === "ERR") throw new Error("gateway timeout");
  return { flights: [{ number: "AZ123", airline: "ITA", price: 210 }] };
}

// ── tool: book_flight ─────────────────────────────────────────────
const bookFlightMeta: ToolMetadata = {
  name: "book_flight",
  inputSchema: {
    type: "object",
    required: ["flight"],
    properties: { flight: { type: "string" } },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["pnr"],
    properties: { pnr: { type: "string" } },
    additionalProperties: false,
  },
  produces: ["book_flight.pnr"],
  enables: [],
  idempotent: false,
  policyTags: ["write"],
};

async function bookFlightExecutor(args: Record<string, unknown>) {
  return { pnr: `PNR-${String(args.flight).slice(0, 6)}` };
}

// ── LLM simulator: un copione passo-passo (non reale) ────────────
function createLlm(script: LlmProposal[]): LlmInterface {
  const copy = [...script];
  return {
    plan: async () => {
      const p = copy.shift();
      if (!p) return { type: "reply" as const };
      return p;
    },
  };
}

// ── helper per stampare il risultato ──────────────────────────────
function printOutcome(label: string, out: RunOutcome) {
  console.log(`\n--- ${label} ---`);
  console.log(`  status: ${out.status}`);
  if (out.status === "DONE") {
    const f = out.state.facts;
    console.log(`  satisfiedGoals: ${out.state.satisfiedGoals.join(", ")}`);
    console.log(`  flights:        ${JSON.stringify(f["search_flights.flights"]?.value)}`);
    console.log(`  pnr:            ${JSON.stringify(f["book_flight.pnr"]?.value)}`);
    console.log(`  reps. level:    ${out.state.recovery.level}`);
  } else if (out.status === "ESCALATED") {
    console.log(`  intent:         ${JSON.stringify(out.intent)}`);
    console.log(`  recovery.level: ${out.state.recovery.level}`);
  } else {
    console.log(`  reason:         ${out.reason}`);
  }
  console.log(`  budgets.modelTurnsRemaining: ${out.state.budgets.modelTurnsRemaining}`);
  console.log(`  failures: ${out.state.failures.map((f) => `${f.type}/${f.tool}`).join(", ") || "none"}`);
}

async function main() {
  // ── Scenario 1: prenotazione felice (goal_spec + 2 tool) ──────
  {
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "p1", weight: 0.5, op: "fact_verified" as const, fact: "search_flights.flights" },
            { id: "p2", weight: 0.5, op: "fact_verified" as const, fact: "book_flight.pnr" },
          ],
        },
      },
      { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK", date: "2026-08-20" } },
      { type: "tool_call", tool: "book_flight", args: { flight: "AZ123" } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([
        ["search_flights", searchFlightsExecutor],
        ["book_flight", bookFlightExecutor],
      ]),
      toolMetadata: new Map([
        ["search_flights", searchFlightsMeta],
        ["book_flight", bookFlightMeta],
      ]),
      budgets: { ...EMPTY_BUDGET },
    });

    const out = await o.runTurn({ destination: "JFK", date: "2026-08-20" });
    printOutcome("Scenario 1: prenotazione felice", out);
  }

  // ── Scenario 2: argomenti errati → REPAIR → corretto ───────────
  {
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "p1", weight: 1, op: "fact_verified" as const, fact: "search_flights.flights" },
          ],
        },
      },
      { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK", date: 123 } }, // date non-string
      { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK", date: "2026-08-20" } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["search_flights", searchFlightsExecutor]]),
      toolMetadata: new Map([["search_flights", searchFlightsMeta]]),
      budgets: { ...EMPTY_BUDGET },
    });

    const out = await o.runTurn({ destination: "JFK" });
    printOutcome("Scenario 2: args invalidi → REPAIR → successo", out);
  }

  // ── Scenario 3: tool transient → retry → ok ────────────────────
  {
    // prima chiamata usa "ERR" per triggerare il throw, poi l'LLM riprova
    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "p1", weight: 1, op: "fact_verified" as const, fact: "search_flights.flights" },
          ],
        },
      },
      { type: "tool_call", tool: "search_flights", args: { from: "ERR", to: "JFK", date: "2026-08-20" } },
      { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK", date: "2026-08-20" } },
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["search_flights", searchFlightsExecutor]]),
      toolMetadata: new Map([["search_flights", searchFlightsMeta]]),
      budgets: { ...EMPTY_BUDGET },
    });

    const out = await o.runTurn({ destination: "JFK" });
    printOutcome("Scenario 3: error transiente → retry determin. → ok", out);
  }

  // ── Scenario 4: tool sconosciuto ripetuto → LOOP → ESCALATE ────
  {
    const unknownCall = () => ({ type: "tool_call" as const, tool: "unknown_tool", args: {} });

    const llm = createLlm([
      {
        type: "goal_spec",
        spec: {
          predicates: [
            { id: "p1", weight: 1, op: "fact_verified" as const, fact: "search_flights.flights" },
          ],
        },
      },
      unknownCall(), unknownCall(), unknownCall(), unknownCall(),
    ]);

    const o = new Orchestrator({
      llm,
      log: new EventLog(),
      tools: new Map([["search_flights", searchFlightsExecutor]]),
      toolMetadata: new Map([["search_flights", searchFlightsMeta]]),
      budgets: { ...EMPTY_BUDGET, recoveryAttemptsRemaining: 5, modelTurnsRemaining: 10 },
    });

    const out = await o.runTurn({ destination: "JFK" });
    printOutcome("Scenario 4: tool sconosciuto ×4 → LOOP → ESCALATE", out);
  }
}

main().catch(console.error);
