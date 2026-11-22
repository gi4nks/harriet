# SPEC-013: Codex Hook Protocol

- **ID**: SPEC-013
- **Cluster**: Adapters
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/adapters/codex.ts` and `src/adapters/codex.test.ts`

## 1. Purpose

Translate Codex CLI hook payloads into Harriet's policy decisions and serialize
results using only the JSON fields supported by each Codex event.

## 2. Scope

- **In scope**: `prompt`, `stop`, `pre_bash`, `pre_edit`, `post_bash`, `post_edit`,
  `session_start`, `post_compact`, and `interrupt` handling; multi-nudge merging;
  test-command recognition and cache invalidation on post-tool events.
- **Out of scope**: Codex CLI binary internals and OS process sandboxing.
- **Entry points**: `handleCodexEvent` and `serializeCodex`.

## 3. Data Model

- `CodexStdout` is one of `pass`, `context`, `block`, or `rewrite` (`src/adapters/codex.ts:51-55`).
- Injected context strings carry `[harriet:<ruleId>]` markers (`src/adapters/codex.ts:81-84`).
- `serializeCodex(out, event)` emits JSON stdout with exit code `0`.

## 4. Flows

1. `prompt` and `stop` collect facts once, merge session history deduplication keys,
   and run `runTurn`. Multiple allowed `anchor-nudge` actions are concatenated with `\n`
   instead of dropping subsequent nudges (`src/adapters/codex.ts:86-107`).
2. `pre_bash` and `pre_edit` evaluate `runTool` using ledger counters without Git
   subprocesses when paired with `collectForEvent`.
3. `post_bash` and `post_edit` invalidate the session facts cache when `cachePath` is
   provided, record `tool_result` or `failure`, and record `test_run` (`outcome: "pass"`)
   when `isTestCommand` recognizes a passing shell test run (`src/adapters/codex.ts:154-193`).
4. `SessionStart(source=compact)` restores bounded open-state context; `PostCompact`
   serializes as `{}` so Codex never rejects `hookSpecificOutput`.
5. `Stop` contexts and vetoes serialize as `{ decision: "block", reason }`.

## 5. Invariants & Business Rules

- Output must contain only fields accepted by the emitting Codex event.
- Multiple allowed prompt nudges within budget must all be delivered, not silently dropped.
- Post-tool events invalidate stale cached facts and never trigger Git subprocesses.

## 6. Operator Surface

Codex receives JSON on stdout with exit code `0`. Hook templates live at
`docs/examples/codex-hooks.json` and `docs/codex-hooks.example.json`.

## 7. Acceptance Criteria (Given/When/Then)

- **G1**: Given two matching `inject_nudge` rules within byte budget on a `prompt` event,
  when `handleCodexEvent` runs, then `context.text` contains both `[harriet:<id>]` lines.
- **G2**: Given a `Stop` context or block result, when serialized, then output uses
  `decision: "block"` and `reason`.
- **G3**: Given a `PostCompact` context result, when serialized, then stdout is `{}`.
- **G4**: Given a passing recognized test command on `post_bash`, when `cachePath` and
  `ledger` are configured, then a `test_run` row is appended and the facts cache is invalidated.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Codex adapter & serializer | `src/adapters/codex.ts` |
| Shared test command recognizer | `src/core/test-commands.ts` |
| Hook templates | `docs/examples/codex-hooks.json`, `docs/codex-hooks.example.json` |
| Tests | `src/adapters/codex.test.ts` |

## 9. Open Questions / Discrepancies

- None.

## 10. Related

- SPEC-014 configuration layering, SPEC-015 host policy pipeline, SPEC-016 ledger and cache.
