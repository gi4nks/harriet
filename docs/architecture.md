# LLM Harness — Architecture Diagram

> Derived from `llm_harness_architecture_design.docx` (v1.0, 30 July 2026)

**Core principle:** *The model may propose. The harness decides.*
State and policy are authoritative outside the model context.

---

## 1. Runtime Overview

```mermaid
flowchart TD
    USER[User] --> CL[Conversation Layer]

    subgraph HARNESS["HARNESS (execution control plane)"]
        direction TB
        SM[State Manager]
        PG[Policy / Guardrails]
        TV[Tool Validator]
        PE[Progress Engine]
        RC[Recovery Controller]
        EP[Escalation Policy]
        CC[Context Compiler]
        MM[Memory Manager]
        BM[Budget Manager]
        OBS[Observability]
    end

    CL --> SM
    MM --> CC
    SM --> CC
    CC --> LLM[LLM]
    LLM -- "proposed action" --> TV
    TV --> SM
    TV --> PE
    PE --> RC
    RC --> EP
    EP --> CL
```

**Responsibility split**

| Layer | Owns | Must NOT do |
|-------|------|-------------|
| LLM | Language, planning, choosing among allowed actions | Own policy, claim success, change budgets, redefine state |
| Harness | Validation, tool execution, state, retry/fallback/escalation | Delegate security or budget decisions to the model |

---

## 2. Canonical State Model

```mermaid
classDiagram
    class ExecutionState {
        executionId
        goal
        facts
        constraints
        satisfiedGoals[]
        missingGoals[]
        lastAction
        failures[]
        progress
        recovery
        budgets
    }
    class GoalState {
        predicates[]
        utility
    }
    class Fact {
        value
        source: USER | TOOL | SYSTEM | DERIVED
        confidence: EXPLICIT | VERIFIED | DERIVED
        timestamp
        expiresAt?
    }
    class RecoveryState {
        level
        reason
        attemptsRemaining
    }
    class BudgetState {
        modelTurnsRemaining
        toolCallsRemaining
        repairAttemptsRemaining
        recoveryAttemptsRemaining
        maxWallTimeMs
        estimatedCostRemaining
        sameFailureLimit
    }
    ExecutionState --> GoalState
    ExecutionState --> Fact
    ExecutionState --> RecoveryState
    ExecutionState --> BudgetState
```

**2.1 Goal predicates — propose vs verify**

*The model proposes the goals. The harness compiles and verifies them.*

All'avvio del task l'LLM emette una `GoalSpec` strutturata in un **DSL vincolato**; l'harness la valida e la **compila** in funzioni pure `(state) => boolean`. La valutazione è 100% deterministica — nessuna chiamata LLM durante l'esecuzione, il modello non può mai marcare i propri goal come soddisfatti.

```json
{
  "predicates": [
    {"id": "p1", "weight": 0.5, "op": "fact_equals", "fact": "destination", "value": "LAX"},
    {"id": "p2", "weight": 0.3, "op": "fact_verified", "fact": "flight.booked"},
    {"id": "p3", "weight": 0.2, "op": "entity_found", "entity": "hotel", "count": 1}
  ]
}
```

| op | Semantica | Argomenti |
|----|-----------|-----------|
| `fact_equals` | valore del fact == value (scalare) | fact, value |
| `fact_verified` | fact esiste con `source: "VERIFIED"` | fact |
| `fact_exists` | fact presente in stato canonico | fact |
| `entity_found` | entità canoniche del tipo >= count | entity, count |
| `constraint_satisfied` | vincolo esplicito soddisfatto | constraint |
| `goal_dependency` | predicato abilitato da un prerequisito | on |

**Niente operatori liberi**: `op` fuori dal set viene rifiutato dal compilatore con feedback strutturato `{path, message, expected, actual}`, che riusa il path REPAIR.

`compile(spec: GoalSpec, toolMetadata, knownFacts) → GoalPredicate[] | CompileError[]`

1. **Parse** — JSON valido, `id`/`op` noti.
2. **Bind** — ogni `fact` esiste in `knownFacts` o nello schema di output di un tool (`produces`); ogni `entity` è una categoria canonica nota.
3. **Type-check** — `fact_equals` solo su scalari; `entity_found` con `count: integer >= 1`.
4. **Output** — funzione pura per predicato, cache per spec identica.

`weight ∈ (0, 1]`, somma non vincolata. Pesi proposti dall'LLM ma **non modificabili a runtime** dal modello:

```
goalUtility(state) = Σ weights(predicates satisfied) / Σ weights(predicates)
```

**State transitions (authoritative events)**

| Event | Mutation | Source |
|-------|----------|--------|
| `USER_MESSAGE` | Facts, preferences, answers | User + parser/validation |
| `MODEL_ACTION_PROPOSED` | none (no trusted mutation) | LLM proposal |
| `GOAL_SPEC_PROPOSED` | pending GoalSpec, non verificata | LLM proposal |
| `GOAL_SPEC_COMPILED` | GoalPredicate[] bindati e type-checked | Harness compiler |
| `ACTION_VALIDATED` | accepted action intent | Harness validator |
| `TOOL_SUCCEEDED` | verified + derived facts | Tool + validator |
| `TOOL_FAILED` | failure record | Harness/tool adapter |
| `PROGRESS_EVALUATED` | progress metrics + status | Progress engine |
| `RECOVERY_ENTERED` | level++, budget-- | Recovery controller |
| `USER_ESCALATION` | pending `UserRequestIntent` | Escalation policy |
| `USER_RESPONSE` | resolve intent + update state | User + schema validation |

---

## 3. Deterministic Progress Engine

```mermaid
flowchart TD
    A[State S_t] --> B[Compute U_goal S_t]
    A --> C[Information gain: new relevant facts]
    A --> D[Action novelty vs recent signatures]
    A --> E[Expected progress from produces/enables]
    A --> F[Constraint progress delta]
    A --> G[Regression: lost verified facts / negative utility]
    A --> H[Repetition: same failure/strategy signature count]
    A --> I[Error penalty: typed failures]

    B --> P[P_t = a·ΔGoal + b·IG + c·Novelty + d·Expected + e·Constraint − f·Regression − g·Repetition − h·Error]
    C --> P
    D --> P
    E --> P
    F --> P
    G --> P
    H --> P
    I --> P

    P --> STATUS{Progress status}
    STATUS -->|STRONG_PROGRESS| CONT[Continue]
    STATUS -->|PROGRESS| CONT
    STATUS -->|NEUTRAL| LIM[Allow limited continuation]
    STATUS -->|STAGNATION| REC[Switch strategy / RECOVERY]
    STATUS -->|REGRESSION| RECOVER[Recover, preserve facts]
    STATUS -->|LOOP| BREAK[Break loop, escalate recovery]
```

**Stagnation rule** — information gain deterministico, ancorato ai predicati compilati. La rilevanza dei fatti è determinata dagli stessi predicati (referenza statica nello `schemaPath`), non da estrazione entità fuzzy:

```
fingerprint(fact) = hash(normalize(fact.rawValue, fact.schemaPath))
newFacts(t)     = verifiedFacts(t) − verifiedFacts(t−1)      // per fingerprint
relevantFacts   = fatti la cui schemaPath è referenziata da un predicato attivo
IG(t)           = |newFacts(t) ∩ relevantFacts| / max(1, |relevantFacts|)

if IG(t) < ε for N consecutive turns and no expected-progress action pending
then status = STAGNATION
```

Due risposte identiche dal tool → stessi fingerprint → `newFacts = ∅` → `IG = 0`, indipendentemente dalla dimensione della risposta.

**Loop detection** — signatures, not raw counts. La strategy signature ora si calcola su **firme canoniche degli operatori** proposti, non su testo LLM: due proposte con stessi `op`+`fact`+`value` collassano nella stessa firma.

```
failureSignature = hash({ type, tool, normalizedFieldErrors })
strategySignature = hash({ op, fact, value, entity })            // dagli operatori DSL
sameFailureSignatureCount  >= MAX_SAME_FAILURE   -> recoveryReason = LOOP
sameStrategySignatureCount >= MAX_SAME_STRATEGY  -> recoveryReason = STAGNATION
```

---

## 4. Retry / Repair / Recovery State Machine

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> EXECUTING
    EXECUTING --> VALIDATING
    VALIDATING --> SUCCESS
    VALIDATING --> TRANSIENT_ERROR
    VALIDATING --> INVALID_ARGUMENT
    VALIDATING --> POLICY_VIOLATION
    VALIDATING --> STAGNATION
    VALIDATING --> IMPOSSIBLE

    TRANSIENT_ERROR --> RETRY_TOOL
    RETRY_TOOL --> EXECUTING
    INVALID_ARGUMENT --> REPAIR
    REPAIR --> EXECUTING
    POLICY_VIOLATION --> REJECT
    POLICY_VIOLATION --> ASK_USER
    STAGNATION --> RECOVERY
    RECOVERY --> EXECUTING
    IMPOSSIBLE --> ESCALATE
    IMPOSSIBLE --> ABORT
    SUCCESS --> DONE
    DONE --> [*]
```

**Error taxonomy → action**

| Failure type | Example | Action |
|--------------|---------|--------|
| Transient tool error | timeout, 503, rate limit | Retry with bounded backoff — **no LLM turn spent** |
| Malformed arguments | wrong type, invalid enum | REPAIR with structured validation feedback |
| Policy violation | requires confirmation / disallowed | Block, request confirmation or terminate |
| Semantic failure | valid but useless result | Measure progress, allow strategy change |
| Repeated semantic failure | same result/strategy | RECOVERY; forbid repeating failed strategy |
| Missing information | required user fact unavailable | Escalate with minimal request |
| Impossible request | no compliant path | Escalate or abort with explanation |

**Budget invariant:** the model never controls or decrements budget values; the harness enforces them. Repeated identical failures short-circuit even when raw retry budget remains.

**Budget enforcement (implementato):** `maxWallTimeMs` è controllato a ogni iterazione del
loop e come deadline per ogni tool call (`withDeadline` → TRANSIENT_ERROR su timeout);
`estimatedCostRemaining` è decrementato a ogni turno/chiamata (contabilità nominale 1 unità)
e blocca la capacità quando esaurito, finché non esiste un modello di pricing reale.

---

## 5. REPAIR / RECOVERY Context Injection

```mermaid
flowchart LR
    subgraph HARNESS_DATA["Harness authoritative state"]
        FACTS[facts]
        GOALS[satisfied / missing goals]
        FAIL[failure: type, signature, reason]
        PROG[progress status + changedFacts]
        DIR[directives]
        ALLOW[allowed / forbidden actions]
        BUD[budget: attempts, toolCalls]
    end

    PROJECT["RecoveryContext projection"] --> SEMA[Semantic instruction<br>"previous 2 attempts produced no progress"]
    FACTS --> PROJECT
    GOALS --> PROJECT
    FAIL --> PROJECT
    PROG --> PROJECT
    DIR --> PROJECT
    ALLOW --> PROJECT
    BUD --> PROJECT
    PROJECT --> CONTEXT[Compiled model context]
    SEMA --> CONTEXT

    CONTEXT --> LLM[LLM]
    LLM -- "proposes new action" --> VAL[Harness validates]
    VAL -. "one-way authority: no writes to scores/budgets/policy/facts" .-> LLM
```

**REPAIR vs RECOVERY**

| Mode | Purpose | Prompt behavior |
|------|---------|-----------------|
| REPAIR | Fix a local, well-identified defect | Show failed action + validation error + known facts + exact repair target. Small context. |
| RECOVERY | Change strategy after stagnation/regression/repeated failure | Explain why previous strategy is blocked, preserve facts, allow alternative strategies + remaining budget. |

**One-way authority rule:** the model consumes recovery context and proposes a new action, but cannot modify progress scores, budgets, policy state, or canonical facts.

**REPAIR source: GoalSpec che non compila.** Una `GoalSpec` con `op` ignoto, `fact` non bindato a schema di tool/knownFacts, o type mismatch viene rigettata dal compilatore e torna al modello come REPAIR con feedback strutturato:

```json
{
  "mode": "REPAIR",
  "failure": {"type": "INVALID_ARGUMENT", "tool": "goal_spec", "field": "p2.fact", "expected": "known_fact | tool.produces", "actual": "flight.booked"}
}
```

Il modello corregge la spec; **non può aggirarla**: senza `GOAL_SPEC_COMPILED` non c'è progress engine.

---

## 6. Level 3 User Escalation

```mermaid
flowchart TD
    DIR[Recovery Directives] --> EP[Escalation Policy]
    EP --> INTENT[UserRequestIntent<br>QUESTION | FORM | CONFIRMATION]
    INTENT --> UI[Structured UI<br>form / buttons / chat]
    INTENT --> W[LLM wording<br>optional]
    UI --> USER[USER]
    W --> USER

    USER --> RESP[USER_RESPONSE]
    RESP --> SV[SCHEMA_VALIDATE]
    SV --> SU[STATE_UPDATE]
    SU --> PE[PROGRESS_ENGINE]
    PE --> EX[EXECUTING]
```

**Intent contract**

```
UserRequestIntent = {
  type: "QUESTION" | "FORM" | "CONFIRMATION"
  reason: "MISSING_INFORMATION" | "CONSTRAINT_CONFLICT" | "AMBIGUITY" | "ACTION_CONFIRMATION"
        | "BUDGET_EXHAUSTED" | "LOOP" | "IMPOSSIBLE" | "NO_ACTION"
  purpose: string
  requiredFields?: Field[]
  knownValues: Record<string, unknown>
  allowedAnswers?: unknown[]
  blocking: boolean
}
```

Le escalation **terminali** (budget esaurito, loop, nessuna azione proponibile, percorso
impossibile) sono emesse dal recovery controller come intents strutturati via
`fromRecoveryReason(reason)` → `fromBudgetExhaustion` / `fromLoop` / `fromImpossible` /
`fromNoAction`, con `reason` macchina e `purpose` leggibile dall'umano.

**Rendering policy**

| Input type | Preferred UI | LLM role |
|------------|--------------|----------|
| Structured value | Form / control / select | Optional label or short explanation |
| Yes/no confirmation | Buttons / confirmation prompt | Optional natural phrasing |
| Complex explanation | Chat message | Concise natural-language explanation |
| Ambiguous preference | Chat question / choice cards | Explaining trade-offs |

**Invariant:** wording is subordinate to the intent contract. If the LLM adds a requirement, changes a field, or asks for unnecessary data, the UI request is rejected and regenerated from the deterministic intent.

---

## 7. Memory, Context Management & Pruning

```mermaid
flowchart TD
    SESSION[SESSION] --> TRANSCRIPT[Transcript]
    SESSION --> WS[Working State]
    SESSION --> LTM[Long-term Memory]

    TRANSCRIPT --> CC[Context Compiler]
    WS --> CC
    LTM --> CC
    CC --> LLM[LLM]

    SESSION --> EVLOG[Event Log<br>append-only, all raw events + tool results]
    EVLOG --> SNAP[Snapshots<br>materialized views]
    SNAP --> WS
```

**Memory classes**

| Class | Retention | Examples |
|-------|-----------|----------|
| EPHEMERAL | Current turn / short TTL | parser output, pagination cursor |
| TASK_STATE | Until task completes | selected hotel, pending action |
| USER_FACT | Persistent if stable | home airport |
| PREFERENCE | Persistent if clearly stable | prefers 4-star hotels |
| DECISION | Session/task scoped | Kyoto removed from itinerary |
| CONSTRAINT | Until changed / task ends | budget cap, date range |
| TOOL_RESULT | Raw in event log, summary in working state | search response + candidates |
| DERIVED | Recomputable where possible | goal utility, rankings |

**Snapshot + event log** — event log is the authoritative historical record; snapshots are materialized views.

```
Event 1..100 -> Snapshot @ 100 -> Events 101..N -> Current State
```

**Context compilation priority**

```
Context = SystemPolicy
        + CurrentStateProjection
        + RelevantMemory
        + RecoveryContext?
        + RecentTurns
        + SelectedToolResults
```

Priority: policy/safety → current goal/state → explicit user constraints/decisions → recovery info → recent conversation → historical detail.

**Retention score**

```
Retention(m) = w_r·Recency + w_l·Relevance + w_i·Importance + w_c·ConstraintValue + w_u·UserExplicitness
```

| Score | Action |
|-------|--------|
| > 0.80 | always include |
| 0.50–0.80 | include if budget permits |
| 0.20–0.50 | retrieve on demand |
| < 0.20 | omit from current context |

**Pruning operations**

| Operation | Meaning | Data preserved? |
|-----------|---------|-----------------|
| EVICT | remove from current model context | Yes |
| SUMMARIZE | compact derived representation | Yes, if raw event retained |
| FORGET | delete under retention/privacy policy | No — only when explicitly permitted |

**Rule:** no recursive summaries. Raw events → canonical state → context projection. Summaries are projections, never authority.

---

## 8. Tool Contract

```mermaid
flowchart TD
    REGISTRY[Tool Registry] --> DEF[ToolMetadata]
    DEF --> SCHEMA[inputSchema / outputSchema<br>JSONSchema]
    DEF --> PROD[produces / enables]
    DEF --> IDEM[idempotent]
    DEF --> RETRY[retryPolicy: maxAttempts, backoffMs]
    DEF --> TAGS[policyTags]

    PROPOSAL[Model proposal] --> VAL[Validator]
    SCHEMA --> VAL
    TAGS --> POL[Policy / authorization]
    POL --> EXEC[Executor]
    RETRY --> EXEC

    EXEC --> TECH[Technical outcome<br>status, latency]
    EXEC --> SEM[SEMANTIC PAYLOAD<br>normalized result]
    TECH --> PE[Progress Engine<br>technical success ≠ progress]
    SEM --> PE
```

**Key rule:** HTTP 200 with empty/irrelevant response is technically successful but may have zero semantic progress. The progress engine evaluates usefulness after normalization.

---

## 9. End-to-End Control Flow

```mermaid
flowchart TD
    UR[USER REQUEST] --> SU[STATE UPDATE]
    SU --> CC[CONTEXT COMPILATION]
    CC --> PRO[LLM PROPOSAL]
    PRO --> VAL[SCHEMA + POLICY VALIDATION]

    VAL -->|invalid| REPAIR[REPAIR]
    REPAIR --> RETRY[LLM RETRY]
    RETRY --> PRO

    VAL -->|valid| EXEC[TOOL EXECUTION]
    EXEC --> SUT[STATE UPDATE]
    SUT --> PE[PROGRESS ENGINE]

    PE -->|progress| CONT[CONTINUE]
    PE -->|failure| RECPOL[RECOVERY POLICY]
    CONT --> CC

    RECPOL --> R1[REPAIR]
    RECPOL --> R2[NEW STRATEGY]
    RECPOL --> R3[ESCALATE]
    R1 --> RETRY
    R2 --> CC
    R3 --> INTENT[USERREQUESTINTENT]
    INTENT --> URESP[USER RESPONSE]
    URESP --> SU
```

---

## 10. Orchestration Loop (Pseudocode)

```text
runTurn(input):
  state = applyUserInput(state, input)
  while budget.hasCapacity():
    context = contextCompiler.build(state)
    proposal = llm.plan(context)
    validation = harness.validateProposal(proposal, state)

    if not validation.ok:
      decision = recoveryController.handleValidationFailure(state, validation)
      if REPAIR: state = decision.state; continue
      if ESCALATE: return escalate(decision.intent)
      return abort(decision.reason)

    result = toolExecutor.execute(proposal.toolCall)
    state = applyToolResult(state, result)
    progress = progressEngine.evaluate(previousState, state)
    state = recordProgress(state, progress)
    decision = recoveryController.decide(state, progress)

    CONTINUE  -> continue
    RECOVER   -> state = enterRecovery(state, decision); continue
    ESCALATE  -> return escalate(decision.intent)
    DONE      -> return state.result
    otherwise -> return abort(decision.reason)

  return escalate(escalationPolicy.fromBudgetExhaustion(state))
```

**Critical rule:** the LLM never decrements its own retry budget, declares an error resolved, marks a goal predicate satisfied without evidence, or overwrites trusted facts. These are harness operations.

---

## 11. Security / Trust Boundaries

```mermaid
flowchart LR
    PROPOSAL[Model proposal] --> SCHEMA_VAL["1. Schema validation<br>(machine-readable)"]
    SCHEMA_VAL --> AUTH["2. Policy + authorization"]
    AUTH --> CONF["3. Confirmation required?"]
    CONF -->|yes| USER[User confirmation]
    USER --> EXEC[Tool execution]
    CONF -->|no| EXEC

    SECRETS[Secrets, credentials, policy metadata] -. stay outside model context .- PROPOSAL
    DERIVED[Model summaries / derived facts] -. untrusted until validated .- EXEC
```

---

## 12. Repository Structure

```text
/harness
  /state        state-manager, goal-predicates, event-log
  /tools        tool-registry, validator, executor, metadata
  /progress     utility, progress-engine, signatures, stagnation
  /recovery     controller, budgets, directives
  /escalation   policy, intent, ui-adapters
  /memory       working-state, long-term, retention, snapshots
  /context      compiler, projections, token-budget
  /policy       authorization, guardrails
  /observability trace, metrics, replay
```

---

## 13. Implementation Roadmap

```mermaid
flowchart LR
    P1[1. Execution kernel<br>state, events, validation, budgets] --> P15[1.5 Goal DSL + compiler<br>GoalSpec, operator set, compile]
    P15 --> P2[2. Progress engine<br>utility, deterministic IG, signatures]
    P2 --> P3[3. Recovery controller<br>state machine, loop breaker]
    P3 --> P4[4. Context compiler<br>projection, token budget]
    P4 --> P5[5. Escalation API<br>intent + UI + resume]
    P5 --> P6[6. Memory layer<br>classes, retention, snapshots]
    P6 --> P7[7. Evaluation<br>failure suites, replay]
```

**Order matters:** state & events first → **Goal DSL + compiler (1.5)** → deterministic validation & budgets → progress engine → recovery → context compilation & memory → escalation & advanced routing.

La fase 1.5 precede il progress engine perché utility, IG, loop detection e context compiler dipendono tutti dai predicati compilati. Exit criteria: `GoalSpec` validata e compilata con errori strutturati; funzioni pure testabili in unit test.
