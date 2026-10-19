# Tutorial — Build Your First Agent

In 10 minutes, build an LLM agent that searches for and books flights, orchestrated by **Harriet**.

## Prerequisites

- Node.js ≥ 18
- A project with `"type": "module"` and `harriet` installed
- `tsx` to run TypeScript without a build (`npx tsx <file>`)

---

## Step 1 — Define the Tools

Declare every tool available to the agent with its **metadata** and **executor**.

```ts
import { ToolMetadata } from "harriet";

const searchFlightsMeta: ToolMetadata = {
  name: "search_flights",
  inputSchema: {
    type: "object",
    required: ["from", "to"],
    properties: {
      from: { type: "string" },
      to:   { type: "string" },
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
  enables: [],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 0 },
  policyTags: ["read"],
};

async function searchFlights(args: Record<string, unknown>) {
  // In production: API call, database query, etc.
  return { flights: [{ number: "AZ123", price: 210 }] };
}
```

The `produces` field tells the harness which fact keys this tool emits. After execution,
the result `{ flights: [...] }` is mapped to `state.facts["search_flights.flights"]`.

---

## Step 2 — Build the LLM Adapter

The LLM receives a text context (known facts, goal, recovery directives) and returns an `LlmProposal`.

```ts
import { LlmInterface, LlmProposal } from "harriet";

function createLlm(script: LlmProposal[]): LlmInterface {
  const copy = [...script];
  return {
    plan: async (_context: string) => {
      const p = copy.shift();
      if (!p) return { type: "reply" };
      return p;
    },
  };
}
```

In production, replace `plan` with a real API call (OpenAI, Anthropic, Gemini, Ollama). The context received by the LLM contains:

```
# policy
You propose actions only. Harriet decides.

# state
{"destination":{"value":"JFK","source":"USER","confidence":"EXPLICIT",...}}

# recovery (only during REPAIR/RECOVERY)
objective: spec-1
directives:
- Fix the failed tool call. Do not repeat the invalid argument.
```

---

## Step 3 — Connect Everything in the Orchestrator

```ts
import { Orchestrator, EventLog, EMPTY_BUDGET } from "harriet";

const llm = createLlm([
  // 1. Propose the goal
  {
    type: "goal_spec",
    spec: {
      predicates: [
        { id: "p1", weight: 1, op: "fact_verified", fact: "search_flights.flights" },
      ],
    },
  },
  // 2. Call the tool
  { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK" } },
]);

const orchestrator = new Orchestrator({
  llm,
  log: new EventLog(),
  tools: new Map([["search_flights", searchFlights]]),
  toolMetadata: new Map([["search_flights", searchFlightsMeta]]),
  budgets: { ...EMPTY_BUDGET },
});
```

---

## Step 4 — Run It

```ts
const outcome = await orchestrator.runTurn({ destination: "JFK" });

if (outcome.status === "DONE") {
  console.log("Flights found:", outcome.state.facts["search_flights.flights"]?.value);
  console.log("Satisfied goals:", outcome.state.satisfiedGoals);
} else if (outcome.status === "ESCALATED") {
  console.log("Escalation:", outcome.intent);
} else {
  console.log("Aborted:", outcome.reason);
}
```

Expected output:

```
Flights found: [{ number: "AZ123", price: 210 }]
Satisfied goals: p1
```

---

## Possible Outcomes

The `outcome` returned by `runTurn` has one of three statuses:

| Status | Meaning | Recommended action |
|--------|---------|--------------------|
| `DONE` | All goal predicates are satisfied | Read the result from `outcome.state.facts` |
| `ESCALATED` | Budget exhausted, loop detected, or agent requested help | Intervene manually or restart with new budgets |
| `ABORTED` | Unrecoverable error (e.g. invalid goal spec with no repair budget) | Inspect `outcome.reason`, fix the issue, and retry |

---

## What Happens Inside the Loop

```
Turn 0: user input → state.facts["destination"] = { value: "JFK", confidence: "EXPLICIT" }

Turn 1: LLM → goal_spec
  harness: parse → compile → setGoal → missingGoals = ["p1"]
  continue

Turn 2: LLM → tool_call(search_flights, {from:"FCO",to:"JFK"})
  harness: validate args ✓ → execute → validate output ✓
  harness: applyToolResult → state.facts["search_flights.flights"] = {...}
  harness: satisfyGoals → p1.evaluate(state) → true → markGoalSatisfied("p1")
  harness: evaluateProgress → STRONG_PROGRESS
  harness: decide → missingGoals empty → DONE
```

---

## Error Handling

### Invalid Arguments

If the LLM proposes `args` that do not match `inputSchema`, the harness **does not execute the tool**. Instead:

1. It emits `handleValidationFailure` with details of the violations.
2. If `repairAttemptsRemaining` budget is available, structured feedback is sent in the next prompt (REPAIR mode).
3. The LLM receives exactly what was wrong and can correct it.

```ts
// Second attempt with corrected args → DONE
```

### Transient Tool Failure

If a tool throws and has a `retryPolicy`, the harness retries in the same LLM turn (no additional LLM cost):

```ts
retryPolicy: { maxAttempts: 3, backoffMs: 100 }
```

After `maxAttempts` attempts, the failure is recorded as `TRANSIENT_ERROR` and the progress engine responds (REGRESSION → RECOVER).

### Unknown Tool

A `tool_call` for an unregistered tool produces an `IMPOSSIBLE` failure. If repeated with the same signature, the loop breaker escalates after `sameFailureLimit` occurrences.

---

## Customize Budgets

```ts
const orchestrator = new Orchestrator({
  // ...
  budgets: {
    ...EMPTY_BUDGET,
    modelTurnsRemaining: 10,       // max 10 LLM proposals
    toolCallsRemaining: 20,        // max 20 tool calls
    repairAttemptsRemaining: 2,    // max 2 corrections for invalid args
    recoveryAttemptsRemaining: 1,  // max 1 strategy change
    sameFailureLimit: 5,           // tolerate 5 identical failures before escalation
  },
});
```

---

## Debugging and Audit

### Event Log

```ts
const log = new EventLog();
const orchestrator = new Orchestrator({ ..., log });

const outcome = await orchestrator.runTurn({ destination: "JFK" });
console.log(log.all()); // array of all state transition events
```

### Trace and Replay

```ts
import { summarizeTraces, replay } from "harriet";

// After a run:
const summary = summarizeTraces(traces);
console.log(summary); // { modelTurns, toolCalls, escalations, recoveries, repairSuccess }

// Replay without an LLM:
await replay(traces, (event) => {
  console.log(event.phase, event.timestamp);
});
```

---

## Next Steps

1. Replace the scripted LLM with a real API (OpenAI, Anthropic, Ollama).
2. Add more tools: `book_flight`, `cancel_flight`, `lookup_weather`.
3. Create a `GoalSpec` with more predicates and different weights.
4. Connect `MemoryStore` for retention scoring across multiple turns.

The file `use-cases/flight-booking.ts` contains four complete runnable scenarios (`make demo`).
