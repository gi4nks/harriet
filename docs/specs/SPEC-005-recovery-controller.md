# SPEC-005: Recovery Controller & Directives

- **ID**: SPEC-005
- **Cluster**: Recovery
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Decides what the loop does after every progress evaluation: CONTINUE, REPAIR,
RECOVER, ESCALATE, ABORT, or DONE. Also maps validation/policy failures to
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
1. `progress.status === "PROGRESS"/"STRONG_PROGRESS"` with score ≥ 0.3 → **CONTINUE**.
2. `"LOOP"` → if `sameFailureExceeded()` → **ESCALATE** `loop detected: …`
   else **CONTINUE** (the orchestrator already decremented the same-failure counter).
3. `"STAGNATION"`/`"REGRESSION"` → if `recoveryAttemptsRemaining > 0` →
   **RECOVER** (decrement), else **ESCALATE** `recovery budget exhausted`.
4. `"NEUTRAL"` → **CONTINUE**.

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
- **G1**: Given PROGRESS status, When `decide` runs, Then the decision is
  CONTINUE (src/recovery/controller.ts:33-36).
- **G2**: Given STAGNATION and `recoveryAttemptsRemaining: 1`, When `decide` runs
  twice, Then the first is RECOVER and the second is ESCALATE `recovery budget
  exhausted` (controller.ts:38-44).
- **G3**: Given a validation result with `message: "disallowed"`, When
  `handleValidationFailure` runs with repair budget > 0, Then REPAIR and the
  repair budget decrements (controller.ts:16-22).
- **G4**: Given the same disallowed violation until repair budget is exhausted,
  When `handleValidationFailure` runs, Then ESCALATE with `policy violation:
  repair budget exhausted` (controller.ts:16-24).
- **G5**: Given `buildRecoveryContext(state, "REPAIR")`, When inspected, Then the
  context has mode REPAIR, the failure, directives and budget
  (directives.ts:21-40).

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
