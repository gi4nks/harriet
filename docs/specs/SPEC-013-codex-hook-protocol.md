# SPEC-013: Codex Hook Protocol

- **ID**: SPEC-013
- **Cluster**: Adapters
- **Status**: Implemented
- **Date**: 2026-10-10
- **Source**: reverse-engineered and regression-tested from `src/adapters/codex.ts` and `src/adapters/codex.test.ts`

## 1. Purpose

Serialize Harness decisions in the JSON shape accepted by the specific Codex hook event. Hook output fields are event-dependent; returning a field accepted by another event can make Codex reject the hook response.

## 2. Scope

- **In scope**: common pass/block output; event-specific context and permission rewrites; session-state restoration after compaction.
- **Out of scope**: Codex hook installation and policy evaluation.
- **Entry points**: `serializeCodex` and `handleCodexEvent`.

## 3. Data Model

`CodexStdout` is one of `pass`, `context`, `block`, or `rewrite`. `serializeCodex(out, event)` returns JSON text and an exit code. Session restoration receives a session ID and optional text from `openState`.

## 4. Flows

### 4.1 Happy path

1. A Codex hook event is mapped to a Harness event.
2. The adapter returns a pass, block, context, or rewrite result.
3. The serializer emits fields supported by that Codex event.
4. After compaction, Codex invokes `SessionStart` with `source=compact`; the configured session-start hook loads and injects open state.

### 4.2 Edge cases & error handling

- `PostCompact` context is serialized as `{}` because Codex does not accept `hookSpecificOutput` for that event.
- No open state yields `{}`.
- A Stop context is serialized as `decision: block` plus `reason`, not `hookSpecificOutput`.

## 5. Invariants & Business rules

- Output must contain only fields supported by the event that emitted it.
- `handleCodexEvent` invokes fact collection at most once per call and only on events that evaluate prompt, stop, or pre-tool policy (`prompt`, `stop`, `pre_bash`, `pre_edit`). Lifecycle and post-tool recording events (`session_start`, `post_compact`, `post_edit`, `post_bash`, `interrupt`) do not trigger fact collection.
- The hook configuration must use `SessionStart` with matcher `compact` for post-compaction state reinjection.
- The example configuration must not register an additional `PostCompact` context hook.

## 6. UI / UX surface

No UI. Codex receives the JSON response on hook stdout.

## 7. Acceptance criteria (Given/When/Then)

- **G1**: Given a `SessionStart` context result, when serialized, then `hookSpecificOutput` identifies `SessionStart` and contains `additionalContext`.
- **G2**: Given a `PostCompact` context result, when serialized, then output is `{}` and does not contain `hookSpecificOutput`.
- **G3**: Given a Stop context result, when serialized, then output uses `decision: block` and `reason`.
- **G4**: Given a `pre_bash`, `post_bash`, or `session_start` event, when `handleCodexEvent` runs, then fact collection is invoked once for `pre_bash` and zero times for `post_bash` and `session_start`.

## 8. Key implementation map

| Concern | File(s) |
|---|---|
| Codex event handling and serialization | `src/adapters/codex.ts` |
| Event protocol regressions | `src/adapters/codex.test.ts` |
| Installable example hooks | `docs/codex-hooks.example.json` |
| Operator guidance | `docs/handbook.md` |

## 9. Open questions / discrepancies

- The internal `post_compact` event remains accepted for compatibility, but it cannot inject context. The installed Codex configuration should rely on `SessionStart(source=compact)`.

## 10. Related

- SPEC-ISSUES ISSUE-010 (Stop output) and ISSUE-012 (PostCompact output).
- `src/adapters/codex.test.ts`.
