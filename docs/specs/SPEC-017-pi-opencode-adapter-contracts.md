# SPEC-017: Pi and OpenCode Adapter Contracts

- **ID**: SPEC-017
- **Cluster**: Adapters
- **Status**: Implemented
- **Date**: 2026-10-19
- **Source**: reverse-engineered from `src/adapters/pi.ts`, `src/adapters/opencode.ts`, and their tests

## 1. Purpose

Record how Pi and OpenCode events map to Harriet's shared host policy pipeline
and where host response semantics differ. These contracts are code-level
adapter behavior; they do not certify compatibility with every upstream host
version.

## 2. Scope

- **In scope**: registered events, prompt/tool decision translation, policy
  configuration lookup, session/context callbacks, and inert or optional hooks.
- **Out of scope**: shared condition/action semantics (SPEC-015), global and
  project configuration format (SPEC-014), persistent ledger semantics
  (SPEC-016), and Codex JSON serialization (SPEC-013).
- **Entry points**: `registerPiExtension` and `createHarriet`.

## 3. Data Model

- Pi receives prompt/tool event values through `PiEvent` and optional `PiCtx`
  (`src/adapters/pi.ts:8-22`). Dependencies include rules/CWD, fact collection,
  session lookup, budgets, and sinks (`src/adapters/pi.ts:28-44`).
- OpenCode uses input/output shapes for chat, tool, compaction, permission, and
  idle events (`src/adapters/opencode.ts:8-44`).
- Both adapters load global and project rules using `loadRuleConfig` unless an
  explicit `rules` array is provided (`src/adapters/pi.ts:43-50`,
  `src/adapters/opencode.ts:46-54`).

## 4. Flows

### 4.1 Pi

1. `input` and `before_agent_start` invoke the shared prompt pipeline and
   return transformed prompt text or a display message when actions exist
   (`src/adapters/pi.ts:57-77`).
2. `tool_call` invokes the shared tool pipeline; deny returns
   `{ block: true, reason }`, and a configured rewrite mutates the input
   (`src/adapters/pi.ts:79-90`).
3. `tool_result` delegates to the supplied callback.
4. `agent_settled` checks idleness, evaluates outstanding stop rules, and
   delivers a follow-up message for a stop veto (`src/adapters/pi.ts:92-107`).
5. `session_before_compact` returns the optional core summary
   (`src/adapters/pi.ts:109`).

### 4.2 OpenCode

1. `chat.message` appends supplied open obligations, evaluates the prompt, and
   appends selected action text to output parts (`src/adapters/opencode.ts:61-76`).
2. `tool.execute.before` evaluates the tool; denial throws, while a configured
   rewrite mutates the output arguments (`src/adapters/opencode.ts:78-90`).
3. `tool.execute.after`, compaction, and `session.idle` delegate to optional
   callbacks (`src/adapters/opencode.ts:92-109`).
4. `permission.ask` is a no-op unless the integration marks that capability
   live (`src/adapters/opencode.ts:101-105`).

## 5. Invariants & Business Rules

- Both adapters use the shared policy core; their response/application
  semantics are host-specific.
- If explicit rules are supplied, they are used directly. Otherwise rules are
  loaded from built-ins, global configuration, and the configured project
  `cwd` (SPEC-014).
- The adapter defaults `cwd` to `process.cwd()`; integrations must supply the
  active project directory when the process directory differs.
- A `gate_deny` blocks a tool call in both adapter code paths; prompt nudges
  are context/message transformations rather than hard tool blocks.
- Pi's settled-turn stop handling is a follow-up message. OpenCode has no
  Codex-style Stop continuation in this adapter contract.
- `permission.ask` does not mutate output in the current implementation.
- Unit tests of the adapter functions do not prove the upstream host invokes
  these events or honors their returned values.

## 6. UI / UX Surface

No Harriet UI is defined. Pi may display a custom message; OpenCode receives
updated parts, errors, or context through its plugin callbacks.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Pi prompt action:** Given a prompt rule matches, when Pi emits `input`,
  then the adapter returns transformed text containing the rule marker.
- **G2 — Pi tool denial:** Given a tool rule produces `gate_deny`, when Pi
  emits `tool_call`, then the result blocks the call with its reason.
- **G3 — Pi active turn:** Given a stop rule matches while the agent is not
  idle, when `agent_settled` fires, then no follow-up is sent.
- **G4 — OpenCode prompt action:** Given a prompt action is selected, when
  `chat.message` runs, then its marked text is appended to output parts.
- **G5 — OpenCode tool denial:** Given a matching gate rule, when
  `tool.execute.before` runs, then the adapter throws the denial reason.
- **G6 — Project policy path:** Given a project policy and explicit adapter
  `cwd`, when either adapter evaluates an event, then that project's rules are
  loaded and applied.
- **G7 — Inert permission hook:** Given `permissionAskLive` is false, when
  OpenCode emits `permission.ask`, then the adapter leaves output unchanged.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Pi extension event mapping | `src/adapters/pi.ts` |
| OpenCode plugin event mapping | `src/adapters/opencode.ts` |
| Project policy loading | `src/config/rules.ts` |
| Regression tests | `src/adapters/pi.test.ts`, `src/adapters/opencode.test.ts` |

## 9. Open Questions / Discrepancies

- Real host-version compatibility must be verified against each supported Pi
  and OpenCode version; current tests use adapter-level fixtures.
- OpenCode's permission hook is intentionally inert in this adapter until the
  host capability is confirmed by the integration.

## 10. Related

- SPEC-013 Codex hook response protocol.
- SPEC-014 shared policy configuration.
- SPEC-015 shared host policy pipeline.
- SPEC-016 ledger and fact persistence.
