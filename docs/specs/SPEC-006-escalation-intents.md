# SPEC-006: Escalation Intents & Factories

- **ID**: SPEC-006
- **Cluster**: Escalation
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Structured, machine-readable "I need the human" objects. When the harness cannot
continue deterministically, it emits a `UserRequestIntent` — typed reason,
purpose, known values, and (for FORM/MISSING_INFORMATION) required fields —
instead of an opaque error. Integrations (lens TUI/daemon) render these and can
collect user responses back through `validateUserResponse`.

## 2. Scope
- **In scope**: intent types, reason union, factory functions, response
  validation, recovery-reason mapping.
- **Out of scope**: how intents are rendered/answered in lens (lens SPEC-106).
- **Entry points**: factories + `fromRecoveryReason` + `validateUserResponse`
  (all public).

## 3. Data Model
- `UserRequestType = "QUESTION" | "FORM" | "CONFIRMATION"` (src/escalation/intent.ts:1).
- `EscalationReason` (src/escalation/intent.ts:2-4): MISSING_INFORMATION,
  CONSTRAINT_CONFLICT, AMBIGUITY, ACTION_CONFIRMATION, BUDGET_EXHAUSTED, LOOP,
  IMPOSSIBLE, NO_ACTION, POLICY_VIOLATION.
- `Field` (src/escalation/intent.ts:6): `{ id, label, required?, type? }`.
- `UserRequestIntent` (src/escalation/intent.ts:13): `{ type, reason, purpose,
  fields?, knownValues, allowedAnswers?, blocking }`.

## 4. Flows

### 4.1 Factories (src/escalation/policy.ts:4-67)
- `fromMissingInformation(fields, knownValues)` → QUESTION with fields
  (policy.ts:4-13).
- `fromConstraintConflict(purpose, knownValues)` (policy.ts:15-17),
  `fromAmbiguity(purpose, knownValues, allowedAnswers?)` (:19-21),
  `fromActionConfirmation(purpose, knownValues)` (:23-25).
- `fromBudgetExhaustion(purpose)` (:45-47), `fromLoop(purpose)` (:49-51),
  `fromImpossible(purpose)` (:53-55), `fromNoAction(purpose)` (:57-59),
  `fromPolicyViolation(purpose)` (:61-63).

### 4.2 Recovery-reason mapping (src/escalation/policy.ts:69-80)
`fromRecoveryReason(reason)` maps ESCALATE reasons to intents, in order:
1. contains "loop" → LOOP
2. contains "policy" → POLICY_VIOLATION
3. contains "budget" → BUDGET_EXHAUSTED
4. contains "impossible"/"no compliant" → IMPOSSIBLE
5. else → AMBIGUITY
(Order matters: "policy violation: repair budget exhausted" contains both
"policy" and "budget" — policy wins.)

### 4.3 Response validation (src/escalation/policy.ts:27-43)
`validateUserResponse(intent, response)` returns `{ ok, errors }`:
- FORM: every required field must be present and non-empty.
- CONFIRMATION: response must contain the confirmation key.
- QUESTION: no required fields → ok if response parses.
Delegates to schema-style checks; used by integrations to gate the resume path.

## 5. Invariants & Business rules
- Every escalation is a QUESTION/FORM/CONFIRMATION — never a bare string.
- `blocking: true` on every terminal intent (from factories).
- `fromRecoveryReason` ordering: loop > policy > budget > impossible > ambiguity.

## 6. UI / UX surface
Rendered by lens: `[Goal] ⚠️ ESCALATED (NO_ACTION) — …`, `lens ask --goal`
prints the intent reason + purpose.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given `fromMissingInformation([{id:"from",required:true}], {})`, When
  inspected, Then type is QUESTION, reason MISSING_INFORMATION and
  `fields[0].id === "from"` (policy.ts:4-13).
- **G2**: Given `fromRecoveryReason("policy violation: repair budget exhausted")`,
  When mapped, Then reason is POLICY_VIOLATION (policy.ts:69-80).
- **G3**: Given `fromRecoveryReason("loop detected: same failure signature
  repeated")`, When mapped, Then reason is LOOP (policy.ts:70-71).
- **G4**: Given a FORM intent and a response missing a required field, When
  `validateUserResponse` runs, Then `ok === false` with an error for that field
  (policy.ts:27-43).
- **G5**: Given `fromNoAction("agent produced no actionable proposal …")`, When
  inspected, Then reason is NO_ACTION and `blocking === true` (policy.ts:57-59).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| Intent types + reason union | src/escalation/intent.ts:1-20 |
| Factories + mapping + response validation | src/escalation/policy.ts:4-80 |
| Consumption in the loop | src/orchestrator.ts:455-464 (ESCALATED returns) |

## 9. Open questions / discrepancies
- `validateUserResponse` has no caller inside harness — the resume path exists
  only in the API (lens daemon v1 terminates on escalation, no interactive
  resume yet).
- `fromActionConfirmation` exists but no code path emits it (the policy gate
  hard-blocks instead of asking) — confirmed open item in lens SPEC-103.

## 10. Related
- SPEC-005 (ESCALATE decisions feed `fromRecoveryReason`), SPEC-008 (loop
  returns), lens SPEC-106 (daemon rendering). Tests: escalation/policy.test.ts.
