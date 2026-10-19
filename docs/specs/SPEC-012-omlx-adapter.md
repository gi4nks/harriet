# SPEC-012: oMLX Adapter

- **ID**: SPEC-012
- **Cluster**: Adapters
- **Status**: Implemented (baseline)
- **Date**: 2026-08-08
- **Source**: reverse-engineered from code (files listed in §8)

## 1. Purpose
Zero-dependency bridge from harness to the self-hosted oMLX server
(localhost:11434/v1, OpenAI-compatible `/chat/completions`). Uses native `fetch`
(Node 18+) — no runtime dependencies — and enforces the proposal JSON contract
both client-side (`response_format: json_object`) and server-side prompt.

## 2. Scope
- **In scope**: chat completions request shape, auth header, response parsing.
- **Out of scope**: streaming (explicitly off), other providers (lens provider
  layer handles those), pricing.
- **Entry points**: `createOmlxLlm(opts)` (public).

## 3. Data Model
- `OmlxOptions` (src/llm/omlx.ts:4-11): `{ baseUrl?, model, apiKey?, temperature? }`.
- `LlmInterface` (src/orchestrator.ts:24-31): `{ plan(context) => LlmProposal }`.

## 4. Flows

### 4.1 Request (src/llm/omlx.ts:18-39)
1. Normalize `baseUrl` (default `http://localhost:11434/v1`, trailing slashes
   stripped — omlx.ts:19).
2. `temperature` default 0 (deterministic, omlx.ts:20).
3. `Authorization: Bearer <apiKey>` header when a key is set (omlx.ts:21-22).
4. POST `${baseUrl}/chat/completions` with messages
   `[system: PROPOSAL_INSTRUCTIONS, user: "# context\n…\n# your proposal (JSON only)"]`,
   `stream: false`, `response_format: { type: "json_object" }` (omlx.ts:26-38).

### 4.2 Response (src/llm/omlx.ts:40-48)
1. Non-OK HTTP → throw `omlx request failed: HTTP <status> <body>` (omlx.ts:40-42).
2. Parse `choices[0].message.content` → `parseProposal(content)` (omlx.ts:43-47).

## 5. Invariants & Business rules
- Zero runtime dependencies — only `fetch` + the parser.
- Temperature 0 by default: the harness wants deterministic proposals.
- The system prompt ALWAYS carries PROPOSAL_INSTRUCTIONS (the contract);
  lens's WiseProvider path uses the same instructions via its adapter
  (lens src/harness/adapter.ts).

## 6. UI / UX surface
None — library. Used by harness demos (`make demo-omlx`) and as reference for
the lens provider layer (which wraps `@gi4nks/wise` for the TUI/daemon).

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given `createOmlxLlm({ model: "m" })` without baseUrl, When a plan is
  requested, Then the request goes to `http://localhost:11434/v1/chat/completions`
  (omlx.ts:19, 26).
- **G2**: Given `apiKey` set, When a plan is requested, Then the request carries
  `Authorization: Bearer <apiKey>` (omlx.ts:21-22).
- **G3**: Given a 401 response, When a plan is requested, Then the promise
  rejects with `omlx request failed: HTTP 401 …` (omlx.ts:40-42).
- **G4**: Given a valid response with `choices[0].message.content`, When parsed,
  Then the result is the `parseProposal` outcome (omlx.ts:43-47).
- **G5**: Given the request body, When inspected, Then `stream` is false,
  `temperature` is 0 by default and `response_format.type` is `json_object`
  (omlx.ts:29-38).

## 8. Key implementation map
| Concern | File(s) |
|---|---|
| oMLX client | src/llm/omlx.ts:18-50 |
| Proposal contract | src/llm/parse.ts:35-40 |
| Demo | Makefile `demo-omlx` target, use-cases/ |

## 9. Open questions / discrepancies
- No request timeout/abort — a hung server blocks the run until the socket
  timeout (SPEC-ISSUES-009).
- `stream: false` — no token streaming; for long proposals the whole response
  must arrive before parsing (acceptable for the 24B model used in practice).
- The demo requires `OMLX_API_KEY` in the environment (Makefile) — same
  convention as lens (`GLB_OMLX_API_KEY` via homo/.env.local).

## 10. Related
- SPEC-009 (parseProposal + instructions), SPEC-008 (LlmInterface consumer),
  lens SPEC-107 (provider layer incl. OMLX routing). Tests: llm/omlx.test.ts.
