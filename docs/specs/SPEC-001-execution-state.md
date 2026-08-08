# SPEC-001: Execution State & Transitions

- **ID**: SPEC-001
- **Cluster**: Core
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
The single source of truth for a harness run: an immutable `ExecutionState`
mutated only through `StateManager` transitions, with an append-only `EventLog`
recording every transition. All deterministic decisions (validation, progress,
budget, recovery) read this state — never the LLM.

## 2. Scope
- **In scope**: state shape, transition semantics, event log, initial state.
- **Out of scope**: how the orchestrator decides between transitions (SPEC-008),
  persistence/replay of states (SPEC-011).
- **Entry points**: `createInitialState` (public), `StateManager` methods (public),
  `EventLog` (public).

## 3. Data Model
- `Fact` (src/types.ts:4) — `{ value, source: USER|TOOL|SYSTEM|DERIVED (line 1),
  confidence: EXPLICIT|VERIFIED|DERIVED (line 2), schemaPath?, expiresAt? }`.
- `Constraint` (src/types.ts:13) — `{ id, fact?, value?, satisfied }`.
- `ProgressState` (src/types.ts:26) — status union (line 22) + score + components.
- `RecoveryState` (src/types.ts:32) — `{ level, reason, attemptsRemaining }`.
- `BudgetState` (src/types.ts:38) + `EMPTY_BUDGET` (src/types.ts:48-56).
- `FailureRecord` (src/types.ts:62), `ActionRecord` (src/types.ts:71).
- `GoalState` (src/types.ts:78) — `{ predicates: GoalPredicate[], utility, specId? }`.
- `ExecutionState` (src/types.ts:92) — executionId, goal, facts, constraints,
  failures, satisfiedGoals, missingGoals, lastAction, progress, recovery, budgets.
- `createInitialState(executionId, budgets)` (src/types.ts:106) — empty goal,
  empty facts, `progress: {status:"NEUTRAL", score:0}`.

## 4. Flows

### 4.1 Happy path
1. Orchestrator creates `createInitialState` (src/types.ts:106).
2. `applyUserInput` writes input facts with source USER / confidence EXPLICIT
   (src/state/state-manager.ts:38-49).
3. `setGoal` registers the compiled goal and seeds `missingGoals`
   (src/state/state-manager.ts:77-82).
4. `applyToolResult` writes tool facts as VERIFIED (src/state/state-manager.ts:51-57).
5. `markGoalSatisfied` moves a predicate id from missingGoals to satisfiedGoals
   (src/state/state-manager.ts:97-102).
6. Every step appends an event via `EventLog.append(executionId, type, payload)`
   (src/state/event-log.ts:28).

### 4.2 Edge cases & error handling
- `applyToolFailure` pushes a `FailureRecord` (src/state/state-manager.ts:59-63).
- `markGoalSatisfied` is idempotent (no duplicate ids, line 99).
- `enterRecovery` increments level, stores reason, decrements attemptsRemaining
  (src/state/state-manager.ts:104-110).
- All transitions deep-clone the state first — no in-place mutation of the
  previous state (src/state/state-manager.ts:31-36).

## 5. Invariants & Business rules
- State is only mutated through `StateManager.transition` (deep-clone + log).
- Tool facts are ALWAYS `confidence: "VERIFIED"` (src/state/state-manager.ts:54).
- User facts are ALWAYS `source: "USER"` unless overridden (line 43).
- `missingGoals` is derived from the goal's predicate ids (line 80).

## 6. UI / UX surface
None — library. Consumers read `ExecutionState` and `EventLog` directly (lens
harness slice reads `outcome.state.satisfiedGoals/missingGoals/recovery`).

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given a fresh `createInitialState("e1")`, When inspected, Then
  `goal.predicates` is `[]`, `facts` is `{}`, `progress.status` is `"NEUTRAL"`
  and `recovery.level` is 0 (src/types.ts:106-119).
- **G2**: Given `applyUserInput({destination: {value:"LAX"}})`, When the state is
  inspected, Then the fact exists with `source:"USER"`, `confidence:"EXPLICIT"`
  and a timestamp (src/state/state-manager.ts:38-49).
- **G3**: Given `applyToolResult({facts:{f:{value:1}}})`, When the state is
  inspected, Then `f.confidence === "VERIFIED"` and `f.source === "TOOL"`
  (src/state/state-manager.ts:51-57).
- **G4**: Given a goal with predicates `p1`, `p2` and `markGoalSatisfied(p1)`,
  When the state is inspected, Then `satisfiedGoals` contains `p1`, `missingGoals`
  contains only `p2` (src/state/state-manager.ts:97-102).
- **G5**: Given any transition, When `EventLog.getAll()` is read, Then an event
  with the matching `HarnessEventType` was appended (src/state/event-log.ts:28-40).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| State types + EMPTY_BUDGET + createInitialState | src/types.ts:1-119 |
| Transitions (immutable, logged) | src/state/state-manager.ts:28-111 |
| Event log | src/state/event-log.ts:24-45 |

## 9. Open questions / discrepancies
- `HarnessEventType` (src/state/event-log.ts:1) and the trace phases in
  src/observability/trace.ts overlap in naming — two event vocabularies exist.
- `markGoalSatisfied` logs `PROGRESS_EVALUATED` (src/state/state-manager.ts:98),
  which is misleading (it is not a progress evaluation) — see SPEC-011.

## 10. Related
- SPEC-008 (orchestrator consumes these transitions), SPEC-003 (progress reads
  state diffs), SPEC-011 (events/traces). Tests: types.test.ts,
  state-manager.test.ts, event-log.test.ts.
