# SPEC-008: Orchestrator Loop

- **ID**: SPEC-008
- **Cluster**: Orchestrator
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
`Orchestrator.runTurn` is the whole deterministic loop: budget gate → LLM
proposes → goal compile / schema+policy validation → tool execution → progress
evaluation → recovery decision → repeat until DONE, ESCALATED or ABORTED.
Everything the LLM does not decide (state, validation, progress, budgets,
recovery, escalation) happens here, 100% outside the model.

## 2. Scope
- **In scope**: loop mechanics, proposal dispatch, redundancy/no-op detection,
  wall-time check, onTurn hook, RunOutcome.
- **Out of scope**: each subsystem's internals (SPEC-001…007).
- **Entry points**: `Orchestrator` class, `OrchestratorDeps` (public).

## 3. Data Model
- `OrchestratorDeps` (src/orchestrator.ts:33-52): `{ llm, log, tools: Map,
  budgets, compileCtx?, toolMetadata: Map, constraints?, onTurn? }`.
- `RunOutcome` (src/orchestrator.ts:60-65): `{ status: DONE|ESCALATED|ABORTED,
  state, reason?, intent? }`.

## 4. Flows

### 4.1 The loop (src/orchestrator.ts:256-464)
1. Seed user input facts (goal, cwd, …) via `applyUserInput`.
2. `while (budgets.hasCapacity())` (orchestrator.ts:256) — wall-time pre-check
   escalates `wall-time budget exhausted` (orchestrator.ts:262-267).
3. `spendTurn()`, deep-clone previous state, then call `planWithDeadline` with
   the absolute run deadline; the orchestrator propagates an `AbortSignal` and
   enforces the deadline around the model call (orchestrator.ts:153-164, 278-282).
4. Dispatch:
   - `goal_spec` → parse (spec-002) → compile → **redundant identical goal**
     counts as no-op (orchestrator.ts:313-330) → else `setGoal` + continue
     (orchestrator.ts:268-332).
   - `tool_call` → executor lookup; unknown tool → IMPOSSIBLE failure +
     TOOL_FAILED (orchestrator.ts:336-343); schema validation → REPAIR on
     failure (orchestrator.ts:345-360); **policyCheck gate**
     (orchestrator.ts:362-379); execution via the retry-aware `executeTool`
     (retryPolicy maxAttempts/backoff, orchestrator.ts:213-245, 385) →
     output schema validated (OUTPUT_INVALID → SEMANTIC failure,
     orchestrator.ts:387-397) → `applyToolResult` (facts VERIFIED) or
     `applyToolFailure` on exception (orchestrator.ts:399-417).
   - `reply`/unknown → no-op streak (orchestrator.ts:420-432).
5. `satisfyGoals` + `evaluateProgress` + LOOP counter + `recordProgress` +
   `onTurn?.(progress, state)` (orchestrator.ts:433-438).
6. `recovery.decide(...)` → DONE / ESCALATE (intent) / ABORT / RECOVER
   (orchestrator.ts:439-457).
7. Loop exit without decision → ESCALATE `budget exhausted` (orchestrator.ts:460-464).

### 4.2 Context (src/orchestrator.ts:96-112)
`buildContext` projects goal predicates (signature + satisfied flag), facts and
progress — the goal projection was added 2026-08-08 after live testing showed
the model re-proposing goal_spec because it never saw the goal was registered.

## 5. Invariants & Business rules
- No LLM call outside `llm.plan` (the deterministic path is model-free).
- Tool executors never run on validation or policy failures.
- Every tool result fact is VERIFIED; every user fact is EXPLICIT/USER.
- A run bounds its own wait for LLM and tool calls by the wall-time deadline;
  transport cancellation still depends on each LLM/tool implementation honoring
  its supplied signal.
- Identical goal_spec re-proposals escalate NO_ACTION (orchestrator.ts:313-330).

## 6. UI / UX surface
None — library. Lens renders `RunOutcome` (renderOutcome) and streams per-turn
progress through `onTurn` (goalHandler, daemon GoalRunner).

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given a scripted LLM proposing goal_spec then a successful tool_call,
  When `runTurn` runs, Then status is DONE and the predicate is satisfied
  (orchestrator.test.ts happy path).
- **G2**: Given a model that keeps proposing an identical goal_spec, When
  `runTurn` runs, Then status is ESCALATED with reason NO_ACTION after
  `sameFailureLimit` turns (orchestrator.ts:313-330).
- **G3**: Given a policy-blocked command, When `runTurn` runs, Then the executor
  is never called and the run escalates POLICY_VIOLATION after the repair budget
  is exhausted (orchestrator.ts:362-386).
- **G4**: Given `onTurn` provided, When `runTurn` runs, Then the callback fires
  after each progress evaluation with status + score (orchestrator.ts:438).
- **G5**: Given `maxWallTimeMs: 0` (or exhausted budgets), When `runTurn` starts,
  Then it escalates immediately (orchestrator.ts:256-267, SPEC-004).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| Orchestrator + deps + loop | src/orchestrator.ts:33-464 |
| Context projection | src/orchestrator.ts:96-112 |
| Redundant goal_spec detection | src/orchestrator.ts:313-330, predicatesEqual :63-70 |
| Policy gate | src/orchestrator.ts:362-379 |
| Retry-aware execution | src/orchestrator.ts:213-245 (executeTool) + :381-417 |
| Output validation → SEMANTIC failure | src/orchestrator.ts:387-397 |

## 9. Open questions / discrepancies
- Generic LLM/tool implementations that ignore the supplied `AbortSignal` may
  continue doing work after the orchestrator's deadline rejection
  (SPEC-ISSUES-004).
- `recentTurns`/`recoveryMode` are reset after every plan call — only the LAST
  REPAIR feedback reaches the prompt (orchestrator.ts:283-284).
- The no-op detector treats any non-goal_spec/tool_call proposal as no-op;
  unknown-but-JSON proposal shapes also land in `reply` via parseProposal
  (SPEC-009).

## 10. Related
- All other baseline specs (subsystems), lens SPEC-101/102 (integration).
  Tests: orchestrator.test.ts (22 tests).
