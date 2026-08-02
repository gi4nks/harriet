# harness

Deterministic execution control plane for production LLM agents.

*The model may propose. The harness decides.*

- Canonical state + append-only event log outside the model.
- LLM-proposed `GoalSpec` compiled into pure boolean predicates.
- Deterministic progress engine (`P_t`): goal delta, information gain, novelty, expected progress, regression, repetition, error.
- Budgeted recovery state machine with loop breaker.
- Structured `UserRequestIntent` escalation.
- Token-budgeted context compiler.
- Memory classes + retention scoring.
- Trace recorder + replay for regression testing without the LLM.

## Usage

```ts
import { Orchestrator, EventLog, EMPTY_BUDGET } from "./src/index.js";

const orchestrator = new Orchestrator({
  llm: myLlmAdapter,
  log: new EventLog(),
  tools: new Map([["search_flights", myExecutor]]),
  toolMetadata: new Map([[
    "search_flights",
    {
      name: "search_flights",
      inputSchema: { type: "object", required: ["from"], properties: { from: { type: "string" } } },
      outputSchema: { type: "object", required: ["flights"], properties: { flights: { type: "array" } } },
      produces: ["search_flights.flights"],
      enables: [],
      idempotent: true,
      policyTags: [],
    },
  ]]),
  budgets: EMPTY_BUDGET,
});
const outcome = await orchestrator.runTurn({ destination: "LAX" });
```

## Test

```bash
npm test
```
