# SPEC-004: Budgets & Nominal Cost

- **ID**: SPEC-004
- **Cluster**: Recovery
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Hard, deterministic bounds on a harness run: turns, tool calls, repairs,
recoveries, wall time, and nominal cost. The loop is gated by
`BudgetManager.hasCapacity()` — when any budget is exhausted the run escalates
instead of spinning.

## 2. Scope
- **In scope**: BudgetManager semantics, EMPTY_BUDGET defaults, capacity gating,
  same-failure limit.
- **Out of scope**: what the orchestrator does on exhaustion (SPEC-005/008),
  real token pricing (nominal only — see §9).
- **Entry points**: `BudgetManager` (public), `EMPTY_BUDGET` (public).

## 3. Data Model
- `BudgetState` (src/types.ts:38-46): `modelTurnsRemaining, toolCallsRemaining,
  repairAttemptsRemaining, recoveryAttemptsRemaining, maxWallTimeMs,
  estimatedCostRemaining, sameFailureLimit`.
- `EMPTY_BUDGET` (src/types.ts:48-56): `20/50/3/2/120_000/1000/3`.
- Internal `sameFailureCount` (src/recovery/budgets.ts:5).

## 4. Flows

### 4.1 Spending (src/recovery/budgets.ts:30-54)
1. `spendTurn()` — modelTurnsRemaining −1, estimatedCostRemaining −1 (nominal
   1 unit/LLM turn, line 30-34).
2. `spendToolCall()` — toolCallsRemaining −1, estimatedCostRemaining −1
   (line 36-40).
3. `spendRepair()` / `spendRecovery()` — respective counters −1 (line 42-48).
4. `decrement("sameFailure"|"repair"|"recovery")` — used by the orchestrator's
   LOOP detection and validation-failure paths (line 50-54).

### 4.2 Capacity gating (src/recovery/budgets.ts:21-28)
`hasCapacity()` is true iff ALL of: modelTurnsRemaining > 0, toolCallsRemaining
> 0, maxWallTimeMs > 0, estimatedCostRemaining > 0. The orchestrator's
`while (this.budgets.hasCapacity())` (src/orchestrator.ts:256) exits and escalates
`fromBudgetExhaustion("budget exhausted")` when any hits zero.

### 4.3 Same-failure limit
`sameFailureExceeded()` = `sameFailureCount >= sameFailureLimit`
(budgets.ts:56-58); the orchestrator increments it on LOOP progress
(src/orchestrator.ts:437) and RecoveryController escalates with
`loop detected: same failure signature repeated` (controller.ts:46-48).

## 5. Invariants & Business rules
- Budgets are monotonic — never refilled mid-run (no mechanism exists).
- Capacity requires ALL budgets positive (AND semantics, not OR).
- Cost is nominal (1 unit per LLM turn, 1 per tool call) until a real pricing
  model exists (budgets.ts:32, 38).

## 6. UI / UX surface
None — library. Lens sets `maxWallTimeMs: 600_000` for self-hosted latency
(lens src/harness/index.ts) and per-command budgets for `/fix`.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given `modelTurnsRemaining: 2`, When `spendTurn()` is called twice,
  Then `hasCapacity()` is false (budgets.ts:21-34).
- **G2**: Given `estimatedCostRemaining: 2`, When `spendTurn()` + `spendToolCall()`
  run, Then `estimatedCostRemaining === 0` and `hasCapacity()` is false
  (budgets.ts:30-40, budgets.test.ts:27-32).
- **G3**: Given `sameFailureLimit: 3`, When `decrement("sameFailure")` runs 3
  times, Then `sameFailureExceeded()` is true even with turn budget remaining
  (budgets.ts:50-58).
- **G4**: Given `EMPTY_BUDGET`, When inspected, Then every counter is positive
  and `estimatedCostRemaining === 1000` (src/types.ts:48-56).
- **G5**: Given `clone()`, When the clone's budgets are spent, Then the original
  is unaffected (budgets.ts:15-19).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| BudgetManager | src/recovery/budgets.ts:3-59 |
| BudgetState + EMPTY_BUDGET | src/types.ts:38-56 |
| Loop gating + exhaustion escalation | src/orchestrator.ts:256, 460-464 |

## 9. Open questions / discrepancies
- `maxWallTimeMs` is checked between turns and enforced around in-flight LLM
  and tool calls through deadlines and `AbortSignal` (src/orchestrator.ts:153-164,
  221-232). Generic transports must honor the signal to stop their underlying
  work (SPEC-ISSUES-004).
- `decrement("repair")` duplicates `spendRepair()` semantics — two code paths
  for the same counter (budgets.ts:42-54).

## 10. Related
- SPEC-005 (controller consumes budget state), SPEC-008 (loop gating),
  SPEC-ISSUES-004/005. Tests: recovery/budgets.test.ts.
