# SPEC INDEX — harness

Spec-driven baseline for the **harness** project (deterministic execution control
plane). Reverse-engineered from code on 2026-08-08 with `path:line` evidence.
Principle: **The model may propose. The harness decides.**

Cluster map: Core (state/events) · DSL (GoalSpec) · Progress (P_t) · Recovery
(budgets/controller) · Escalation (intents) · Tools (metadata/validation) ·
Orchestrator (runTurn loop) · LLM (proposal parsing) · Context (compilation) ·
Observability (trace/replay) · Adapters (oMLX).

## Registry

| ID | Feature | Cluster | Status | Tests |
|----|---------|---------|--------|-------|
| SPEC-001 | Execution state & transitions | Core | **Implemented (baseline)** — `ExecutionState` + `StateManager` transitions + `EventLog` | types.test, state-manager.test, event-log.test |
| SPEC-002 | GoalSpec DSL & compiler | DSL | **Implemented (baseline)** — 6 operators, compile-time binding, predicate signatures | goal-spec.test, compiler.test |
| SPEC-003 | Progress engine P_t | Progress | **Implemented (baseline)** — weighted score, status thresholds, information gain, fingerprinting | progress-engine.test, fingerprint.test, signatures.test |
| SPEC-004 | Budgets & nominal cost | Recovery | **Implemented (baseline)** — BudgetManager, capacity gating, same-failure limit | budgets.test |
| SPEC-005 | Recovery controller & directives | Recovery | **Implemented (baseline)** — decide(), REPAIR/RECOVER/ESCALATE/ABORT, validation-failure policy path | controller.test |
| SPEC-006 | Escalation intents & factories | Escalation | **Implemented (baseline)** — UserRequestIntent, 9 reasons, fromRecoveryReason mapping | policy.test |
| SPEC-007 | Tool metadata & schema validation | Tools | **Implemented (baseline)** — ToolMetadata (incl. policyCheck), validateSchema, ToolRegistry | validator.test, tool-registry.test |
| SPEC-008 | Orchestrator loop | Orchestrator | **Implemented (baseline)** — runTurn: budgets → LLM proposal → compile/validate/execute → progress → decide | orchestrator.test |
| SPEC-009 | LLM proposal parsing | LLM | **Implemented (baseline)** — parseProposal (fenced-JSON tolerant), PROPOSAL_INSTRUCTIONS | (covered by orchestrator.test) |
| SPEC-010 | Context & memory | Context | **Implemented (baseline)** — compileContext with TokenBudget, projections, MemoryStore retention | compiler.test, memory.test |
| SPEC-011 | Observability: trace & replay | Observability | **Implemented (baseline)** — TraceRecorder phases, summarizeTraces, replay | replay.test |
| SPEC-012 | oMLX adapter | Adapters | **Implemented (baseline)** — zero-dep OpenAI-compatible client (localhost:11434/v1) | omlx.test |
| SPEC-013 | Codex hook protocol | Adapters | **Implemented** — serialize only event-supported fields; restore post-compaction state via `SessionStart(source=compact)` | codex.test |
| SPEC-014 | Policy configuration and CLI inspection | Policy / Adapters / CLI | **Implemented** — `enabled: false`, global/project rule layers, `harriet rules` and `harriet log` | rule-source, config/rules, cli, Pi/OpenCode adapter tests |

## Cross-cutting findings (SPEC-ISSUES.md)

See SPEC-ISSUES.md for code-vs-doc discrepancies and open questions collected
while reverse-engineering the baseline.
