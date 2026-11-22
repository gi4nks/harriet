# SPEC-019: Canonical HostRuntime, Claude Code, Antigravity & CLI DX

- **ID**: SPEC-019
- **Cluster**: Runtime / Adapters / CLI
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/runtime/host-runtime.ts`, `src/adapters/{claude-code,antigravity}.ts`, `src/cli/harriet.ts`, and their tests

## 1. Purpose

Unify stateful policy evaluation across all supported coding agents via a single
canonical runtime, provide first-class adapters for Claude Code and Antigravity,
and expose onboarding and dry-run CLI commands (`init`, `eval`, `doctor`, `stats`).

## 2. Scope

- **In scope**: `createHostRuntime`, Claude Code hook handler/serializer,
  Antigravity single-process hook handler/serializer, and CLI subcommands
  `on --host`, `init`, `eval`, `doctor`, `stats`, `--help`, `--version`.
- **Out of scope**: upstream host CLI installation and OS sandboxing.
- **Entry points**: `createHostRuntime`, `handleClaudeCodeEvent`, `serializeClaudeCode`,
  `handleAntigravityEvent`, `serializeAntigravity`, `runCli`.

## 3. Data Model

- `CanonicalEvent`: `session_start`, `pre_compact`, `prompt`, `pre_tool`, `post_tool`, `stop`.
- `HostDecision`: `{ kind: "pass" | "context" | "block" | "rewrite", text?, reason?, updatedInput?, actions, observedActions, rows, configError? }`.

## 4. Flows

1. **`HostRuntime.handle(event)`** (`src/runtime/host-runtime.ts`):
   - Loads layered `HarrietConfig` once per call; config errors trigger `onError` and fail open.
   - `post_tool` normalizes tool aliases (`bash`/`edit`), appends outcome (`tool_result` / `failure`
     and `test_run` on recognized passing tests), and invalidates the session cache.
   - `pre_tool` reads ledger counters (`includeGit: false`), normalizes tool aliases for rules
     (`run_command` → `Bash`, `view_file`/`read_file` → `Read`, `write_to_file`/`apply_patch` → `Edit`),
     and enforces `gate_deny` / `gate_rewrite`.
   - `prompt` and `stop` collect facts with TTL/ledger-size cache validation, merge session
     dedupe keys, run `runTurn`, and combine all allowed context nudges with `\n`.
2. **Claude Code adapter** (`src/adapters/claude-code.ts`):
   - Normalizes `file_path` → `path` and `cmd` → `command`; serializes `PreToolUse` (`permissionDecision`),
     `UserPromptSubmit`/`SessionStart` (`additionalContext`), and `Stop` (`decision: "block"`).
3. **Antigravity adapter** (`src/adapters/antigravity.ts`):
   - Maps `toolCall` (`run_command`, `view_file`, `write_to_file`, `replace_file_content`), extracts
     `PLANNER_RESPONSE` from `transcriptPath` on `Stop` when `lastAssistantMessage` is absent, and
     serializes `{ decision: "deny" | "continue" | "allow" }` / `{ additionalContext }`.
4. **CLI DX** (`src/cli/harriet.ts`):
   - `harriet init` generates `.harriet.yaml`/`.harriet.json` without overwriting unless `--force`.
   - `harriet eval` dry-runs tool/prompt policy with zero ledger writes.
   - `harriet doctor` checks config, lint issues, active presets/locales, and storage paths.
   - `harriet stats` prints today's ledger totals.

## 5. Invariants & Business Rules

- Antigravity hooks run in a single Node process with no multi-process shell wrapper.
- `harriet eval` never mutates the operational ledger.
- `harriet init` refuses to overwrite existing config without `--force`.

## 6. Operator Surface

`harriet on --host <codex|claude-code|antigravity> <event>`, `harriet init`, `harriet eval`,
`harriet doctor`, `harriet stats`, `harriet --help`, `harriet --version`.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Claude Code PreToolUse & Stop:** Given `PreToolUse` reading `.env` via `file_path`
  or `Stop` claiming completion after an unverified edit, when handled and serialized,
  then `PreToolUse` emits `permissionDecision: "deny"` and `Stop` emits `decision: "block"`.
- **G2 — Antigravity transcript Stop:** Given a `Stop` payload with `transcriptPath` containing
  a `PLANNER_RESPONSE` claiming completion after a recorded edit, when `handleAntigravityEvent` runs,
  then `serializeAntigravity` emits `{ decision: "continue", reason }`.
- **G3 — Dry-run eval isolation:** Given `harriet eval --tool Bash --cmd "git push --force"`,
  when run, then decision is `block` and no ledger file is modified.
- **G4 — Safe init overwrite guard:** Given an existing `.harriet.yaml`, when `harriet init`
  runs without `--force`, then exit code is `1` and existing config is untouched.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Canonical runtime | `src/runtime/host-runtime.ts` |
| Claude Code adapter | `src/adapters/claude-code.ts` |
| Antigravity adapter | `src/adapters/antigravity.ts` |
| CLI DX | `src/cli/harriet.ts` |
| Hook templates | `docs/examples/*.json` |
| Tests | `src/runtime/host-runtime.test.ts`, `src/adapters/{claude-code,antigravity}.test.ts`, `src/cli/harriet.test.ts` |

## 9. Open Questions / Discrepancies

- None.

## 10. Related

- SPEC-013, SPEC-014, SPEC-015, SPEC-016, SPEC-017.
