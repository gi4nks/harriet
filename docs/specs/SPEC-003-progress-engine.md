# SPEC-003: Progress Engine P_t

- **ID**: SPEC-003
- **Cluster**: Progress
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Deterministic measurement of "is the run making progress" between two execution
states. The score feeds `RecoveryController.decide` (SPEC-005) so the harness
can CONTINUE, RECOVER, or ESCALATE without trusting the model's self-report.

## 2. Scope
- **In scope**: the P_t formula, status thresholds, information gain, fact
  fingerprinting, failure signatures, goal utility.
- **Out of scope**: what the orchestrator DOES with the status (SPEC-005/008).
- **Entry points**: `evaluateProgress(prev, next, opts?)` (public).

## 3. Data Model
- `ProgressWeights` (src/progress/progress-engine.ts:6): goal, info, novelty,
  expected, constraint, regression, repetition, error.
- `DEFAULT_WEIGHTS` (src/progress/progress-engine.ts:11-14): `goal:1, info:1,
  novelty:0.5, expected:0.5, constraint:0.5, regression:1, repetition:1, error:1`.
- `ProgressState` (src/types.ts:26): `{ status, score, components }`.

## 4. Flows

### 4.1 Score computation (src/progress/progress-engine.ts:65-84)
```
score = w.goal·Δgoal + w.info·IG + w.novelty·novelty + w.expected·expected
        + w.constraint·constraint − w.regression·regression − w.repetition·repetition − w.error·error
```
Components:
- `Δgoal = goalUtility(next) − goalUtility(prev)` (src/progress/utility.ts:3).
- `IG` (information gain) = verified-fact deltas weighted by relevance to the
  goal's factRefs (src/progress/fingerprint.ts:39, relevantFacts at :31,
  newVerifiedFacts at :18).
- `novelty` = 1 iff lastAction signature changed (progress-engine.ts:20-24).
- `expected` = 0.5 iff the last action's tool matches a goal factRef prefix
  (progress-engine.ts:26-34).
- `constraint` = satisfied/total constraints (progress-engine.ts:36-39).
- `regression` = 1 iff a VERIFIED fact disappeared (progress-engine.ts:41-51).
- `repetition` = 1 iff the last failure signature repeated (progress-engine.ts:53-59,
  src/progress/signatures.ts:4).
- `error` = 0.5 iff a new failure was added (progress-engine.ts:61-63).

### 4.2 Status thresholds (progress-engine.ts:86-103)
1. `repetition > 0` → **LOOP**.
2. score ≈ 0 with ALL components zero and same lastAction signature → **STAGNATION**.
3. score ≥ 0.3 → **STRONG_PROGRESS**; ≥ 0.05 → **PROGRESS**; > −0.05 → **NEUTRAL**;
   else → **REGRESSION**.

## 5. Invariants & Business rules
- P_t is a pure function of `(prev, next)` — same states, same score.
- Only VERIFIED facts count for IG and regression (fingerprint.ts:18-31).
- LOOP status is exclusively driven by repeated failure signatures; a repeated
  successful action is NOT a loop (signatures differ by kind).
- `evaluateProgress` is called by the orchestrator after EVERY tool turn and
  goal satisfaction pass (src/orchestrator.ts:431-438).

## 6. UI / UX surface
None — library. Consumers read `progress.status/score` (lens progress lines,
harness store slice).

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given a new VERIFIED fact referenced by the goal, When `evaluateProgress`
  runs, Then score includes `w.info·IG` with IG = number of relevant new verified
  facts (src/progress/fingerprint.ts:39, progress-engine.ts:68).
- **G2**: Given the same failure signature appearing twice, When `evaluateProgress`
  runs, Then status is `LOOP` (progress-engine.ts:87, signatures.ts:4).
- **G3**: Given no state change and the same last action, When `evaluateProgress`
  runs, Then status is `STAGNATION` (progress-engine.ts:88-99).
- **G4**: Given a VERIFIED fact that disappears, When `evaluateProgress` runs,
  Then `components.regression === 1` and the score is reduced by `w.regression`
  (progress-engine.ts:41-51, 82).
- **G5**: Given a tool call matching a goal factRef prefix, When `evaluateProgress`
  runs, Then `components.expected === 0.5` (progress-engine.ts:26-34).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| P_t formula + thresholds | src/progress/progress-engine.ts:65-114 |
| Information gain + fingerprints | src/progress/fingerprint.ts:14-45 |
| Failure/strategy signatures | src/progress/signatures.ts:4-10 |
| Goal utility | src/progress/utility.ts:3 |

## 9. Open questions / discrepancies
- `goalUtility` (src/progress/utility.ts:3) implementation detail: utility is
  computed from satisfied predicates weighted by predicate weight — verify
  against goal-spec weights when wiring GWT tests.
- STAGNATION requires `!!next.lastAction` — a state with NO action yet can never
  be STAGNATION even with zero score (progress-engine.ts:97-98).

## 10. Related
- SPEC-005 (decide consumes status), SPEC-008 (loop wiring),
  SPEC-001 (state diff inputs). Tests: progress/progress-engine.test.ts,
  progress/fingerprint.test.ts, progress/signatures.test.ts.
