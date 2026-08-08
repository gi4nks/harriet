# SPEC-009: LLM Proposal Parsing

- **ID**: SPEC-009
- **Cluster**: LLM
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
The single, tolerant bridge between free-form LLM text and the strict
`LlmProposal` union. `parseProposal` accepts fenced JSON and trailing prose,
and — crucially — degrades ANY unparseable output to `{ type: "reply" }` so the
no-op detector (SPEC-008) handles it deterministically instead of crashing the run.

## 2. Scope
- **In scope**: parseProposal normalization + fallback, PROPOSAL_INSTRUCTIONS.
- **Out of scope**: transport (SPEC-012), the loop's reaction to replies (SPEC-008).
- **Entry points**: `parseProposal(text)` (public), `PROPOSAL_INSTRUCTIONS` (public).

## 3. Data Model
- `LlmProposal` (src/orchestrator.ts:24-31): `{ type: "goal_spec", spec } |
  { type: "tool_call", tool, args } | { type: "reply" }` (type imported by the
  parser from orchestrator.ts — see §9).
- `GoalSpec` (src/dsl/goal-spec.ts:17) — the payload of goal_spec proposals.

## 4. Flows

### 4.1 Normalization (src/llm/parse.ts:10-15)
1. trim whitespace.
2. Strip ONE leading ``` or ```json fence (regex `^```(?:json)?\s*`).
3. Strip ONE trailing ``` fence.
4. trim again.

### 4.2 Dispatch (src/llm/parse.ts:16-32)
1. `JSON.parse` the cleaned text.
2. `type === "goal_spec"` with an object `spec` → goal_spec proposal
   (parse.ts:18-20).
3. `type === "tool_call"` with a string `tool` → tool_call with `args ?? {}`
   (parse.ts:21-27).
4. `type === "reply"` → reply (parse.ts:28).
5. ANYTHING else (parse error, unknown shape) → `{ type: "reply" }`
   (parse.ts:29-32).

### 4.3 Prompt contract (src/llm/parse.ts:35-40)
`PROPOSAL_INSTRUCTIONS` tells the model: one JSON object only, no commentary,
no fences, choose exactly one of the three shapes. The oMLX adapter also passes
`response_format: { type: "json_object" }` server-side (SPEC-012).

## 5. Invariants & Business rules
- `parseProposal` NEVER throws — worst case is a safe `reply`.
- Only the first JSON block matters (no extraction of embedded JSON — the whole
  cleaned text must parse).
- goal_spec requires `spec` to be an object; tool_call requires `tool` to be a
  string — partial shapes degrade to reply.

## 6. UI / UX surface
None — library. The reply fallback drives the NO_ACTION escalation visible in
lens (`[Goal] ⚠️ ESCALATED (NO_ACTION)`).

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given fenced JSON `` ```json {"type":"reply"} ``` ``, When
  `parseProposal` runs, Then the result is `{ type: "reply" }`
  (parse.ts:11-15).
- **G2**: Given `{"type":"tool_call","tool":"x","args":{"a":1}}`, When
  `parseProposal` runs, Then the result has type tool_call with the args
  (parse.ts:21-27).
- **G3**: Given a tool_call WITHOUT args, When `parseProposal` runs, Then
  `args` defaults to `{}` (parse.ts:25).
- **G4**: Given `not json at all`, When `parseProposal` runs, Then the result is
  `{ type: "reply" }` and no exception escapes (parse.ts:29-32).
- **G5**: Given `{"type":"goal_spec","spec":{"predicates":[…]}}`, When
  `parseProposal` runs, Then the result is a goal_spec proposal with the spec
  (parse.ts:18-20).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| parseProposal + PROPOSAL_INSTRUCTIONS | src/llm/parse.ts:10-40 |
| LlmProposal type | src/orchestrator.ts:24-31 |
| Adapter usage | src/llm/omlx.ts:25-48, lens src/harness/adapter.ts |

## 9. Open questions / discrepancies
- `LlmProposal` is defined in orchestrator.ts and imported by the parser —
  the type lives with the consumer, not the producer (SPEC-ISSUES-001).
- The fence regex strips only a single leading/trailing fence — double-fenced
  or ``` with language tags other than json still parse via JSON.parse
  (extra fences would fail → reply fallback).

## 10. Related
- SPEC-008 (no-op detection), SPEC-012 (transport), SPEC-002 (goal_spec payload
  validation). Covered by orchestrator.test.ts flows.
