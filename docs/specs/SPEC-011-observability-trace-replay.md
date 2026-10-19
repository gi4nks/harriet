# SPEC-011: Observability — Trace & Replay

- **ID**: SPEC-011
- **Cluster**: Observability
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Every phase of a run is recorded as a `TraceEvent` (LLM_PROPOSAL,
GOAL_SPEC_COMPILED, VALIDATION_OK/FAILED, POLICY_VIOLATION, TOOL_SUCCEEDED/
FAILED, PROGRESS_EVALUATED, RECOVERY_ENTERED, DONE, USER_ESCALATION, …).
Traces can be summarized (metrics) and replayed without the LLM — deterministic
debugging and regression analysis of past runs.

## 2. Scope
- **In scope**: TraceRecorder, summarizeTraces, replay, phase vocabulary.
- **Out of scope**: persistence of traces, comparison with the EventLog
  vocabulary (see §9).
- **Entry points**: `TraceRecorder`, `summarizeTraces`, `replay` (public).

## 3. Data Model
- `TraceEvent` (src/observability/trace.ts:1-15): execution identity, timestamp,
  phase, and optional model/tool/progress measurements. Token values are
  provider-reported and omitted when unavailable.
- `MetricsSummary` (src/observability/replay.ts:3-9): `{ totalPhases,
  llmCalls, toolCalls, toolFailures, escalations, done, wallMs }`.
- `EventLog` (src/state/event-log.ts:24) — the state-transition log (SPEC-001),
  distinct from traces.

## 4. Flows

### 4.1 Recording (src/observability/trace.ts:17-30)
1. The orchestrator calls `record(phase, data)` at every phase boundary
   (src/orchestrator.ts:273-276, 297, 319, 349, 368, 402, 438, 443, 448-464).
2. `TraceRecorder` stores events in order; `getAll()` returns the immutable
   sequence (trace.ts:24).

### 4.2 Summarization (src/observability/replay.ts:11-20)
`summarizeTraces(traces)` counts phases into `MetricsSummary`. `LLM_PROPOSAL`
records actual latency and optional provider token usage; Harriet does not infer
token counts or provider pricing when a transport omits them.

### 4.3 Replay (src/observability/replay.ts:21)
`replay(traces, handler)` iterates the trace sequence calling the handler per
event — deterministic reproduction of the run's phases WITHOUT the LLM.

## 5. Invariants & Business rules
- Traces are append-only and ordered.
- Every loop exit (DONE/ESCALATED/ABORTED) records a terminal phase.
- Replay is side-effect free — it only calls the handler.
- The phase vocabulary is the canonical observable of the loop.

## 6. UI / UX surface
Lens consumes phases indirectly via `onTurn` progress; daemon streams
`[progress]` events. Trace summaries feed future cost reporting.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given a full run, When `TraceRecorder.getAll()` is read, Then the
  phases include LLM_PROPOSAL, GOAL_SPEC_COMPILED (or VALIDATION_*), and a
  terminal phase (orchestrator.test.ts "records traces for every phase").
- **G2**: Given a DONE run, When `summarizeTraces` runs, Then `done === 1` and
  `toolCalls` counts the executed tools (replay.ts:11-20).
- **G3**: Given a policy-blocked run, When traces are read, Then a
  POLICY_VIOLATION phase exists (orchestrator.ts:369).
- **G4**: Given `replay(traces, handler)`, When run, Then the handler receives
  every event in order (replay.ts:21-30).
- **G5**: Given a redundant goal_spec, When traces are read, Then a
  GOAL_SPEC_REDUNDANT phase exists (orchestrator.ts:319).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| TraceEvent + TraceRecorder | src/observability/trace.ts:1-30 |
| Summarize + replay | src/observability/replay.ts:11-30 |
| Record sites | src/orchestrator.ts (phase calls throughout runTurn) |
| State-transition log | src/state/event-log.ts:24-45 |

## 9. Open questions / discrepancies
- Two event vocabularies coexist: `HarnessEventType` (event-log.ts:1) for state
  transitions and `TracePhase` (trace.ts) for loop phases — overlapping names
  (`PROGRESS_EVALUATED`, `GOAL_SPEC_COMPILED` in both). Consumers must know
  which log they are reading.
- `markGoalSatisfied` logs `PROGRESS_EVALUATED` in the EventLog
  (state-manager.ts:98) which is semantically a goal-satisfaction event.

## 10. Related
- SPEC-001 (EventLog), SPEC-008 (record sites). Tests:
  observability/replay.test.ts, orchestrator.test.ts (trace assertions).
