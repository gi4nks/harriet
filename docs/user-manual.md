# Harness — User Manual

> Deterministic execution control plane for production LLM agents.
> *The model may propose. The harness decides.*

## Architecture

```
User Input → [Harness Loop] → Outcome (DONE | ESCALATED | ABORTED)
                  │
      ┌───────────┼───────────┐
      ▼           ▼           ▼
   Context     Proposal    Execution
   Compiler    (LLM)        Engine
      │           │           │
      ▼           ▼           ▼
   State ──→ Progress ──→ Recovery
  Manager     Engine      Controller
      │                       │
      ▼                       ▼
  Event Log              Escalation
  (Audit)                 Policy
```

The harness owns the canonical state, the event log, the progress signal, and the budget/recovery decisions. The LLM only proposes — the harness validates, executes, evaluates, and decides.

---

## Orchestrator

The `Orchestrator` is the main entry point. It runs the control loop:

```
LLM plan → validate proposal → execute tool → evaluate progress → decide (CONTINUE | RECOVER | ESCALATE | DONE)
```

### Setup

```ts
import { Orchestrator, EventLog, EMPTY_BUDGET } from "harness";

const orchestrator = new Orchestrator({
  llm: myLlmAdapter,          // LlmInterface
  log: new EventLog(),         // append-only audit log
  tools: new Map([...]),       // Map<string, executor>
  toolMetadata: new Map([...]), // Map<string, ToolMetadata>
  budgets: { ...EMPTY_BUDGET },
  compileCtx: undefined,       // optional, pre-built CompileContext
  constraints: [               // optional; auto-satisfied when facts[fact] matches value (or exists if value omitted)
    { id: "budget_cap", description: "stay under cap", satisfied: false, fact: "search_flights.price", value: 500 },
  ],
});
```

### `runTurn(input) => Promise<RunOutcome>`

The single public method. Accepts a `Record<string, unknown>` of user facts and returns a `RunOutcome`:

```ts
type RunOutcome =
  | { status: "DONE";      state: ExecutionState }
  | { status: "ESCALATED"; state: ExecutionState; intent: UserRequestIntent }
  | { status: "ABORTED";   state: ExecutionState; reason: string };
```

- **DONE** — all goal predicates satisfied (`missingGoals` empty).
- **ESCALATED** — budgets exhausted, loop detected, or model requested escalation. Caller should handle gracefully (human intervention, fallback).
- **ABORTED** — unrecoverable error.

### LLM Interface

```ts
interface LlmInterface {
  plan(context: string): Promise<LlmProposal>;
}

type LlmProposal =
  | { type: "goal_spec"; spec: GoalSpec }
  | { type: "tool_call"; tool: string; args?: Record<string, unknown> }
  | { type: "reply" };
```

- `goal_spec` — the model proposes a `GoalSpec` (see [Goal DSL](#goal-dsl)). The harness compiles it into pure boolean predicates.
- `tool_call` — the model wants to invoke a registered tool. Args are validated against `ToolMetadata.inputSchema` before execution.
- `reply` — the model wants to talk to the user. Consumed as a turn without side effects; `sameFailureLimit` consecutive non-actionable proposals (`reply` / unknown shapes) escalate with `NO_ACTION` instead of silently draining the turn budget.

---

## Tool Metadata

Every tool must be declared with `ToolMetadata`:

```ts
interface ToolMetadata {
  name: string;                                  // unique tool id
  inputSchema: Record<string, unknown>;          // JSONSchema subset for args
  outputSchema: Record<string, unknown>;         // JSONSchema subset for result
  produces: string[];                            // fact keys this tool emits (e.g. ["search_flights.flights"])
  enables: string[];                             // tools this unlocks
  idempotent: boolean;                           // safe to retry
  retryPolicy?: { maxAttempts: number; backoffMs: number }; // transient retry (same LLM turn)
  policyTags: string[];                          // classification: ["read"], ["write"], etc.
}
```

### Input / Output Validation

- **Before execution**: `proposal.args` validated against `inputSchema`. Invalid args → REPAIR feedback in next prompt.
- **After execution**: tool result validated against `outputSchema` + `produces` paths. Missing required fields → `SEMANTIC` failure → goal NOT satisfied.

### `produces` mapping

The harness maps tool results to fact keys via `produces`. Example:

```ts
produces: ["search_flights.flights"]
// result: { flights: [...] }
// → fact key: "search_flights.flights", value: [...]
```

The dot-path resolves nested fields: `produces: ["weather.forecast.temp"]` extracts `result.forecast.temp`.

Tools WITHOUT `produces` map to a generic fact key `${tool}.result` (e.g. `lookup_weather.result`) — never a domain-specific key.

---

## Goal DSL

The LLM proposes a `GoalSpec` in a constrained JSON DSL. The harness compiles it into deterministic `GoalPredicate` boolean functions.

### Syntax

```ts
interface GoalSpec {
  predicates: GoalSpecPredicate[];
}

type GoalSpecPredicate = {
  id: string;
  weight: number;        // (0, 1]
  op: GoalOperator;      // one of the 6 operators
  fact?: string;
  value?: unknown;
  entity?: string;
  count?: number;
  constraint?: string;
  on?: string;           // goal_dependency only
};
```

### Operators

| Operator | Description | Params |
|----------|-------------|--------|
| `fact_equals` | Fact value equals a specific value | `fact`, `value` |
| `fact_verified` | Fact exists with confidence `VERIFIED` | `fact` |
| `fact_exists` | Fact exists (any confidence) | `fact` |
| `entity_found` | At least `count` facts with `schemaPath` = entity | `entity`, `count` (default 1) |
| `constraint_satisfied` | Named constraint is satisfied | `constraint` |
| `goal_dependency` | Another goal id is satisfied | `on` |

### Satisfaction

A `GoalSpec` is **satisfied** when ALL predicates evaluate to `true`. Each predicate carries a `weight` ∈ (0, 1]; the goal utility (used by the progress engine) is the weighted fraction of satisfied predicates.

### Example

```json
{
  "predicates": [
    { "id": "p1", "weight": 0.6, "op": "fact_verified", "fact": "search_flights.flights" },
    { "id": "p2", "weight": 0.4, "op": "fact_verified", "fact": "book_flight.pnr" }
  ]
}
```

---

## Progress Engine

`evaluateProgress(prev, next)` computes a deterministic `ProgressStatus`:

| Status | Score | Meaning |
|--------|-------|---------|
| `STRONG_PROGRESS` | ≥ 0.3 | Significant advancement |
| `PROGRESS` | ≥ 0.05 | Some advancement |
| `NEUTRAL` | (-0.05, 0.05) | No change |
| `STAGNATION` | ≈ 0 + same strategy | No progress, same action repeated |
| `REGRESSION` | ≤ -0.05 | Verified facts lost |
| `LOOP` | repetition > 0 | Same failure signature repeated |

Components: goal delta, information gain, novelty, expected progress, constraint satisfaction, regression (subtracted), repetition (subtracted), error penalty (new failures only).

---

## Recovery & Budgets

### BudgetState

```ts
interface BudgetState {
  modelTurnsRemaining: number;      // default 20
  toolCallsRemaining: number;       // default 50
  repairAttemptsRemaining: number;  // default 3
  recoveryAttemptsRemaining: number; // default 2
  maxWallTimeMs: number;            // default 120_000
  estimatedCostRemaining: number;
  sameFailureLimit: number;         // default 3
}
```

### Recovery Flow

```
CONTINUE ──→ [next turn]
REGRESSION → RECOVER (consumes recovery budget)
STAGNATION → RECOVER (consumes recovery budget)
LOOP       → sameFailure check → RECOVER or ESCALATE "loop detected"
RECOVERY budget exhausted → ESCALATE
```

The harness NEVER retries an LLM turn. Tool failures use `ToolMetadata.retryPolicy` for same-turn deterministic retry.

**Budget enforcement:** `modelTurnsRemaining`, `toolCallsRemaining`, `maxWallTimeMs`
(wall-clock, checked each loop iteration and as a per-tool-call deadline),
`repairAttemptsRemaining`, `recoveryAttemptsRemaining` and `sameFailureLimit` are all
enforced by the harness. `estimatedCostRemaining` is enforced as a nominal accounting
(1 unit per LLM turn, 1 per tool call) until a real pricing model is wired.

---

## Observability

### Event Log

`EventLog` is the append-only audit trail. Each state transition (via `StateManager`) appends an event. Use `log.all()` to read the full trace.

### Trace Recorder

`TraceRecorder` captures per-turn data (proposal, model metrics). Accessible via replay:

```ts
import { summarizeTraces, replay } from "harness";
```

### Replay

Deterministic replay from stored traces — reproduce any run without an LLM.

---

## Full Export Surface

```ts
// Core
export { Orchestrator, LlmInterface, LlmProposal, RunOutcome }
export { ExecutionState, Fact, createInitialState, EMPTY_BUDGET, BudgetState }
export { EventLog }

// DSL
export { GoalSpec, GoalSpecPredicate, GoalOperator, parseGoalSpec }
export { compileGoalSpec, buildCompileContext, CompileContext }

// Progress
export { evaluateProgress, ProgressState, ProgressStatus }
export { goalUtility, failureSignature, strategySignature }
export { fingerprintFact, newVerifiedFacts, informationGain }

// Recovery
export { BudgetManager, RecoveryController, RecoveryDecision }
export { buildRecoveryContext }

// Escalation
export { UserRequestIntent, fromMissingInformation, fromConstraintConflict,
         fromAmbiguity, fromActionConfirmation, fromBudgetExhaustion, fromLoop,
         fromImpossible, fromNoAction, fromRecoveryReason, validateUserResponse }

// Context
export { compileContext, ContextInputs, TokenBudget, RecoveryContext }

// Tools
export { ToolMetadata, ToolRegistry, validateSchema, ValidationResult }

// Memory
export { MemoryStore, retentionScore, MemoryClass }

// Observability
export { TraceRecorder, summarizeTraces, replay }

// LLM adapters (zero-dep)
export { createOmlxLlm, OmlxOptions, parseProposal }
```
