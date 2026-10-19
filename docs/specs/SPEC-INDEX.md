# Harriet Behavior Specifications

Implementation-linked behavior contracts for Harriet's embedded agent engine
and host policy adapters. Each spec describes verified behavior, cites source
evidence, and defines regression-oriented Given/When/Then criteria. Read the
[Harriet Handbook](../handbook.md) for user and developer guidance.

The model may propose. Harriet's deterministic policy and execution paths make
the decisions within their documented boundaries.

Cluster map: Embedded Engine (state/events, DSL, progress, recovery,
escalation, tools, orchestration, LLM, context, observability) · Host Policy
(facts, triage, rule evaluation, budgets) · Persistence (ledger/cache) · Host
Adapters (Codex, Pi, OpenCode) · Configuration and CLI.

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
| SPEC-015 | Host policy pipeline | Host Policy | **Implemented** — facts, triage, rules/actions, budgets, observe-only, spec-preflight reminder | facts, triage, policy, defaults, core/orchestrator tests |
| SPEC-016 | Session ledger and facts cache | Persistence / Host Policy | **Implemented** — date-sharded JSONL, open-state summaries, cache fallback | ledger, facts-cache, facts tests |
| SPEC-017 | Pi and OpenCode adapter contracts | Adapters | **Implemented** — prompt/tool/session event mappings and host-specific responses | pi.test, opencode.test |
| SPEC-018 | Semantic versioning and releases | Release / CI | **Implemented** — stable SemVer, Conventional Commit bump selection, changelog and annotated tag workflow | semver.test, release.test.mjs |

## Cross-cutting findings (SPEC-ISSUES.md)

See SPEC-ISSUES.md for historical and current code/spec discrepancies, known
limitations, and open engineering questions.
