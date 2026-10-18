# SPEC-005: Recovery Controller & Directives

- **ID**: SPEC-005
- **Cluster**: Recovery
- **Status**: Implemented (current baseline; GWT riallineati 2026-09-19)
- **Date**: 2026-09-19
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Decides what the loop does after every progress evaluation: CONTINUE, REPAIR,
RECOVER, ESCALATE, ABORT, or DONE. DONE has priority when all registered goal
predicates are satisfied. It also maps validation/policy failures to
structured REPAIR feedback so the model can correct itself — always bounded by
the budgets (SPEC-004).

## 2. Scope
- **In scope**: `RecoveryController.decide`, `handleValidationFailure`,
  recovery directives, decision types.
- **Out of scope**: escalation intent construction (SPEC-006), the loop mechanics
  (SPEC-008).
- **Entry points**: `RecoveryController` (public), `buildRecoveryContext` (public).

## 3. Data Model
- `RecoveryDecision` (src/recovery/controller.ts:5): `{ type: "CONTINUE" |
  "REPAIR" | "RECOVER" | "ESCALATE" | "ABORT" | "DONE", reason? }`.
- `RecoveryMode = "REPAIR" | "RECOVERY"` (src/recovery/directives.ts:3).
- `RecoveryContext` (src/recovery/directives.ts:5): `{ mode, objective, failure,
  directives, budget }` — built by `buildRecoveryContext` (:21).

## 4. Flows

### 4.1 decide (src/recovery/controller.ts:33)
1. If `state.missingGoals.length === 0` and at least one goal predicate exists →
   **DONE**, independently of the progress status.
2. `PROGRESS`, `STRONG_PROGRESS`, or `NEUTRAL` → **CONTINUE**.
3. `REGRESSION` → if `recoveryAttemptsRemaining > 0`, **RECOVER** and decrement
   recovery budget; otherwise **ESCALATE** `recovery budget exhausted`.
4. `STAGNATION` or `LOOP` → if `sameFailureExceeded()`, **ESCALATE** `loop detected:
   same failure signature repeated`; otherwise, if recovery budget remains, **RECOVER**
   and decrement it; otherwise **ESCALATE** `recovery budget exhausted`.



### 4.2 handleValidationFailure (src/recovery/controller.ts:16)
1. Any violation with `message === "disallowed"` (policy gate) → consumes repair
   budget; **REPAIR** `policy violation requires correction or user confirmation`
   while budget allows, else **ESCALATE** `policy violation: repair budget exhausted`.
2. Other violations → **REPAIR** `invalid arguments; provide structured validation
   feedback` while repair budget allows, else **ESCALATE** `repair budget exhausted`.

### 4.3 Recovery directives (src/recovery/directives.ts:21-40)
`buildRecoveryContext(state, mode)` projects a minimal context: objective,
last failure, mode-specific directives (e.g. "change strategy — same action
signature failed N times"), and remaining budgets. Injected into the prompt as
`# recovery (MODE)` block (src/context/compiler.ts:17-23).

## 5. Invariants & Business rules
- REPAIR/RECOVER always consume their budget (no infinite free retries).
- Policy violations (disallowed) are NEVER silently retried without budget —
  fixed 2026-08-08 (previously the disallowed branch returned REPAIR without
  decrementing → infinite loop).
- Recovery context is deterministic — same state, same directives.

## 6. UI / UX surface
None — library. `recovery.level` surfaces in lens harness state and progress lines.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given PROGRESS, STRONG_PROGRESS, or NEUTRAL status and unsatisfied goals,
  When `decide` runs, Then the decision is CONTINUE (controller.ts:33-39;
  controller.test.ts:16-21).
- **G2**: Given STAGNATION and `recoveryAttemptsRemaining: 1`, When `decide` runs
  twice, Then the first is RECOVER and the second is ESCALATE `recovery budget
  exhausted` (controller.ts:47-56; controller.test.ts:23-38).
- **G3**: Given REGRESSION and a recovery budget, When `decide` runs, Then it
  returns RECOVER and decrements the recovery budget; when exhausted it returns
  ESCALATE (controller.ts:40-45; controller.test.ts:49-58).
- **G4**: Given LOOP with `sameFailureExceeded() === true`, When `decide` runs,
  Then it returns ESCALATE `loop detected: same failure signature repeated`
  before consuming recovery budget (controller.ts:47-50; controller.test.ts:40-47).
- **G5**: Given a validation result with `message: "disallowed"`, When
  `handleValidationFailure` runs with repair budget > 0, Then REPAIR and the
  repair budget decrements; after exhaustion it returns ESCALATE with
  `policy violation: repair budget exhausted` (controller.ts:16-30;
  controller.test.ts:60-83).
- **G6**: Given at least one goal predicate and no missing goals, When `decide`
  runs, Then it returns DONE before inspecting progress status (controller.ts:33-35;
  covered by the DONE branch in `decide`).
- **G7**: Given `buildRecoveryContext(state, "REPAIR")`, When inspected, Then the
  context projects mode, objective, facts, satisfied/missing goals, last failure,
  directives, constraints and remaining budget (directives.ts:21-40;
  controller.test.ts:86-94).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| RecoveryDecision + RecoveryController | src/recovery/controller.ts:5-60 |
| Directives + RecoveryContext | src/recovery/directives.ts:3-40 |
| Prompt injection of recovery block | src/context/compiler.ts:17-23 |

## 9. Open questions / discrepancies
- `decide` maps NEUTRAL → CONTINUE unconditionally — a run stuck at NEUTRAL
  with changing actions relies on turn-budget exhaustion to escalate
  (controller.ts:44-45).
- The policy branch and generic branch of `handleValidationFailure` differ only
  in the reason string — the disallowed marker is the only discriminator.

## 10. Related
- SPEC-004 (budgets), SPEC-006 (escalation intents from reasons),
  SPEC-008 (loop wiring), SPEC-007 (validation input). Tests:
  recovery/controller.test.ts.
