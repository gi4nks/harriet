# SPEC-ISSUES — harness cross-cutting findings

Discrepancies, dead code, and open questions found while reverse-engineering
the harness baseline (2026-08-08). Each entry cites `path:line` evidence.
Status: Open → assigned SPEC / fixed.

## Orchestrator

- **ISSUE-001 — LlmProposal parsed inside parse.ts but typed in orchestrator.ts**
  — `parseProposal` returns `LlmProposal` imported from `../orchestrator.js`
  (src/llm/parse.ts:1) while the orchestrator imports the same union from its
  own module; the type lives in the orchestrator, not with the parser. Circular
  but harmless. → cleanup candidate.
- **ISSUE-002 — Trace `LLM_PROPOSAL` records no real latency/tokens** — the
  orchestrator records `{ model: { name: "llm", latencyMs: 0, inputTokens: 0,
  outputTokens: 0 } }` (src/orchestrator.ts:276-278): latency and token counts
  are hard-coded 0. `summarizeTraces` therefore reports no meaningful cost data.
  → pricing/token accounting follow-up (spec target).
- **ISSUE-003 — Goal-spec re-proposal loop (fixed 2026-08-08)** — before the
  fix, a model re-proposing an identical goal_spec burned the whole turn budget
  (BUDGET_EXHAUSTED). Now redundant goal_specs (same compiled signatures) count
  as no-ops and escalate NO_ACTION after `sameFailureLimit`
  (src/orchestrator.ts:313-330). Root cause was the context projection: buildContext
  now includes goal predicates + progress (src/orchestrator.ts:99-112). ✅ Fixed.

## Recovery

- **ISSUE-004 — Wall-time budget is not enforced during in-flight LLM calls** —
  the loop checks `maxWallTimeMs` only at turn boundaries (src/orchestrator.ts:262-267);
  a slow LLM response (> budget) is not aborted, the budget is dead on arrival
  and the run escalates BUDGET_EXHAUSTED after the call returns. Live finding on
  localhost oMLX (24B first response ~110s vs 120s default). Mitigated by the
  600s lens default; a per-call deadline/abort is the real fix. → follow-up.
- **ISSUE-005 — Nominal cost accounting** — `spendTurn`/`spendToolCall` decrement
  `estimatedCostRemaining` by exactly 1 unit each (src/recovery/budgets.ts:30-40);
  there is no real pricing model. Documented in code; acceptable for now.

## Tools

- **ISSUE-006 — `tool-registry.ts` is thin** — `ToolRegistry` (src/tools/tool-registry.ts:3)
  exists but the orchestrator uses plain `Map`s; the registry is not wired into
  `runTurn`. → either wire it or mark deprecated.
- **ISSUE-007 — validator `matchesType` unknown types pass** — unknown schema
  `type` values return `true` (src/tools/validator.ts:21-22): a typo in a tool
  schema silently accepts everything for that property. → stricter unknown-type
  handling follow-up.

## Context / memory

- **ISSUE-008 — MemoryStore not wired into the loop** — `MemoryStore`
  (src/memory/memory.ts:13) and `compileContext`'s `memory` input exist, but
  `buildContext` always passes `memory: []` (src/orchestrator.ts:107). The memory
  subsystem is dead code from the loop's perspective. → integration follow-up
  (lens `/goal` does its own memory_entries persistence).

## Adapters

- **ISSUE-009 — oMLX adapter: no streaming, no timeout** — `createOmlxLlm` uses
  `stream: false` and no request timeout/abort (src/llm/omlx.ts:26-38): a hung
  server blocks the run until the client-side socket timeout. → follow-up.

## Issue-to-spec map

| Issue | Spec (fix target) | Status |
|---|---|---|
| 001 | — (cleanup) | Open |
| 002 | — (pricing model) | Open |
| 003 | SPEC-008 | ✅ Fixed 2026-08-08 |
| 004 | SPEC-008 | ⚠️ Mitigated (600s default in lens); per-call deadline open |
| 005 | SPEC-004 | Open (by design, nominal) |
| 006 | SPEC-007 | Open |
| 007 | SPEC-007 | Open |
| 008 | SPEC-010 | Open |
| 009 | SPEC-012 | Open |
