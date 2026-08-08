# SPEC-010: Context Compilation & Memory

- **ID**: SPEC-010
- **Cluster**: Context
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Builds the deterministic prompt context handed to the LLM every turn: policy,
state projection, optional recovery block, memory, and recent turns — bounded by
a token budget so the prompt can never grow unbounded. `MemoryStore` provides
retention-scored recall (currently not wired into the loop — see §9).

## 2. Scope
- **In scope**: compileContext assembly + token budgeting, state projection,
  MemoryStore + retention scoring.
- **Out of scope**: what the orchestrator passes in (SPEC-008), persistence of
  memory across runs.
- **Entry points**: `compileContext`, `TokenBudget`, `projectCurrentState`,
  `MemoryStore` (all public).

## 3. Data Model
- `ContextInputs` (src/context/compiler.ts:8): `{ systemPolicy, stateProjection,
  memory: string[], recovery?, recentTurns: string[] }`.
- `TokenBudget` (src/context/token-budget.ts:1) — budget + `fits(parts)`.
- `MemoryEntry` (src/memory/memory.ts:5): `{ id, class, key, value, ts, lastAccess }`.
- `RetentionWeights` (src/memory/memory.ts:38-49): `{ recency, frequency,
  importance }` with `DEFAULT_RETENTION_WEIGHTS`.

## 4. Flows

### 4.1 compileContext (src/context/compiler.ts:16-34)
1. Assemble blocks in order: `# policy`, `# state`, `# recovery` (only if
   recovery context), `# memory` (only if entries), `# conversation` (only if
   recent turns) — compiler.ts:25-31.
2. Pass through `budget.fits(parts)` (TokenBudget, token-budget.ts:8) — trims
   from the end until the assembled prompt fits the budget (default 4000 tokens,
   compiler.ts:16).
3. Join with `\n\n`.

### 4.2 State projection (src/context/projections.ts:3)
`projectCurrentState(state)` serializes the ExecutionState for the `# state`
block. NOTE: the orchestrator does NOT use this function — it builds its own
richer projection (goal + facts + progress) inline (src/orchestrator.ts:99-112).
`projectCurrentState` is exported but unused by the loop (see §9).

### 4.3 MemoryStore (src/memory/memory.ts:13)
`add/get/list` with `retentionScore(entry, weights, now)` = weighted recency +
frequency + importance (memory.ts:51). `get` updates `lastAccess`.

## 5. Invariants & Business rules
- The assembled context always fits the token budget (fits() trims, never throws).
- Block order is stable: policy → state → recovery → memory → conversation.
- Missing optional blocks are omitted, never empty placeholders.
- Memory scoring is deterministic given (entry, weights, now).

## 6. UI / UX surface
None — library.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given inputs without recovery/memory/turns, When `compileContext` runs,
  Then the output contains only `# policy` and `# state` blocks
  (compiler.ts:25-31).
- **G2**: Given a recovery context, When `compileContext` runs, Then the output
  contains a `# recovery (MODE)` block with objective, failure, directives and
  budget (compiler.ts:17-23).
- **G3**: Given parts exceeding the budget, When `fits` runs, Then the returned
  array omits trailing parts until it fits (token-budget.ts:8).
- **G4**: Given two memory entries with different timestamps, When
  `retentionScore` runs with default weights, Then the newer entry scores higher
  (memory.ts:51, memory.test.ts).
- **G5**: Given a MemoryStore with an entry, When `get` runs twice, Then
  `lastAccess` updates on each read (memory.ts:13-36).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| Context assembly | src/context/compiler.ts:16-34 |
| Token budget | src/context/token-budget.ts:1-20 |
| Projection (unused by loop) | src/context/projections.ts:3 |
| Memory store + retention | src/memory/memory.ts:13-60 |
| Orchestrator's own projection | src/orchestrator.ts:99-112 |

## 9. Open questions / discrepancies
- `MemoryStore` is NOT wired into the loop: `buildContext` always passes
  `memory: []` (src/orchestrator.ts:107) — SPEC-ISSUES-008.
- `projectCurrentState` is dead code from the loop's perspective — the
  orchestrator builds its projection inline (orchestrator.ts:99-112); the two
  projections can drift.

## 10. Related
- SPEC-008 (orchestrator context wiring), SPEC-009 (prompt contract).
  Tests: context/compiler.test.ts, memory/memory.test.ts.
