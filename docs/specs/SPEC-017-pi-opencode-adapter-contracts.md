# SPEC-017: Pi and OpenCode Adapter Contracts

- **ID**: SPEC-017
- **Cluster**: Adapters
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/adapters/pi.ts`, `src/adapters/opencode.ts`, and their tests

## 1. Purpose

Map Pi and OpenCode plugin events into Harriet's policy layer with full parity
for deduplication, stateful loop-breaking, and verification tracking.

## 2. Scope

- **In scope**: `registerPiExtension`, `createPiExtension`, `createHarriet`, and
  `createOpenCodePlugin` event handlers and response shapes.
- **Out of scope**: host internal plugin loader internals.
- **Entry points**: `registerPiExtension`, `createPiExtension`, `createHarriet`, `createOpenCodePlugin`.

## 3. Data Model

- Both adapters load layered configuration via `loadHarrietConfig` (`locales`, `limits`, `mode`)
  when explicit `rules` are omitted.
- Injected markers use `[harriet:<ruleId>]` (and `customType: "harriet"` on Pi `before_agent_start`).

## 4. Flows

1. **Pi (`registerPiExtension` / `createPiExtension`)**:
   - Shares an in-process session `emitted` set merged with `emittedFromHistory` across `input`
     and `before_agent_start` so the same prompt nudge never fires twice in one session.
   - `tool_call` passes normalized tool name plus `sameFailureCount`, `editsSinceTest`, and
     `permission_mode` so `loop-break` enforces cleanly.
   - `agent_settled` runs `runTurn` with `event: "stop"` when idle.
   - `createPiExtension` wires `HostRuntime` directly for automatic `tool_result` ledger recording,
     test verification, and compaction state restoration.
2. **OpenCode (`createHarriet` / `createOpenCodePlugin`)**:
   - `tool.execute.before` never invokes prompt `collect()` (no Git subprocesses on tool gates).
   - `createOpenCodePlugin` wires `HostRuntime` directly across `chat.message`, `tool.execute.before`,
     `tool.execute.after`, `experimental.session.compacting`, and `session.idle`.
   - `permission.ask` remains a safe inert no-op.

## 5. Invariants & Business Rules

- Prompt nudges emitted on `input` are deduplicated before `before_agent_start`.
- Tool gate checks must never invoke Git status/diff subprocesses.

## 6. Operator Surface

Installable examples live at `docs/examples/opencode-plugin.ts` and `docs/examples/pi-extension.ts`.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Pi session dedupe:** Given a session-scoped prompt nudge emitted during `input`,
  when `before_agent_start` runs for the same turn/session, then it does not re-emit the nudge.
- **G2 — Pi tool loop-break:** Given `sameFailureCount: 3` (via `toolFacts` or `HostRuntime`),
  when Pi emits `tool_call` for `Bash`, then `{ block: true, reason }` is returned.
- **G3 — OpenCode no-Git tool gate:** Given a `collect` spy and `tool.execute.before`,
  when OpenCode evaluates a tool call, then `collect` is not invoked.
- **G4 — Batteries-included factories:** Given `createPiExtension` or `createOpenCodePlugin`
  recording 3 failed `Bash` runs, when the 4th run begins, then both block with `loop-break`.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Pi adapter | `src/adapters/pi.ts` |
| OpenCode adapter | `src/adapters/opencode.ts` |
| Canonical runtime | `src/runtime/host-runtime.ts` |
| Tests | `src/adapters/pi.test.ts`, `src/adapters/opencode.test.ts` |

## 9. Open Questions / Discrepancies

- Real upstream host behavior should still be verified whenever host plugin APIs evolve.

## 10. Related

- SPEC-014 configuration, SPEC-015 policy pipeline, SPEC-019 HostRuntime.
