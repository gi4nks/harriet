# SPEC-015: Host Policy Pipeline

- **ID**: SPEC-015
- **Cluster**: Host Policy
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/core/{facts,triage,policy,defaults,orchestrator,lint,test-commands}.ts`

## 1. Purpose

Define the deterministic pipeline turning prompt, tool, and stop events into
candidate actions, bounded enforceable actions, and ledger records.

## 2. Scope

- **In scope**: configurable Git/ledger fact derivation, locale-gated triage,
  rule matching, bypass permission control, category/priority selection, session
  deduplication, UTF-8 byte budgets, and observe-only suppression.
- **Out of scope**: host-specific serialization (SPEC-013, SPEC-017, SPEC-019).
- **Entry points**: `collectTurnFacts`, `classify`, `classifyOpen`, `evaluate`,
  `evaluateTool`, `runTurn`, `runTool`, `lintRules`, `isTestCommand`.

## 3. Data Model

- `TurnFacts` (`src/core/triage.ts`) includes `sourceTouched` derived from configured
  `paths.source` globs alongside `specsPresent`, `specTouched`, `testsTouched`, `changeLogTouched`,
  and ledger counters.
- `Rule` supports optional `allow_bypass_permissions?: boolean`. Default `loop-break` sets
  `allow_bypass_permissions: false`.
- Supported `HostId` values: `"codex" | "claude-code" | "opencode" | "pi" | "antigravity"`.

## 4. Flows

1. `collectTurnFacts` evaluates `paths.source`, `paths.tests`, `paths.specs`, and
   `paths.changelog` against `git status`/`git diff` (within configurable `gitTimeoutMs`)
   and computes session ledger counters. Passing `includeGit: false` skips Git subprocesses.
2. `classify` / `classifyOpen` applies English patterns by default (`locales: ["en"]`).
   Italian intent verbs, clitics, and completion claims activate only when `"it"` is included in `locales`.
3. `evaluateTool` filters out `gate_deny` under `permission_mode: "bypassPermissions"` **only**
   when `rule.allow_bypass_permissions !== false`, before `selectByCategory` selects the winner.
4. `runTurn` enforces `maxContinuations` and UTF-8 `nudgeBudgetBytes` using the exact body
   adapters emit (`text ?? textRef ?? ""`).

## 5. Invariants & Business Rules

- Default active presets are strictly neutral (`safety` + `verification`); `spec-driven`,
  `clarify`, and `artifacts` are opt-in presets.
- Unknown Git or ledger facts stay `null` and never satisfy positive condition matches.
- `runStage2Budgeted` clears its timeout timer in `finally` to prevent timer leaks.
- `argHaystack` inspects `command`, `cmd`, `CommandLine`, `path`, `file_path`, `filePath`,
  `AbsolutePath`, `TargetFile`, and `target_file` before falling back to `JSON.stringify`.

## 6. Operator Surface

Evaluated interactively via `harriet eval` and enforced through `harriet on` or `HostRuntime`.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Custom source globs:** Given `paths.source: ["cmd/**"]`, when `cmd/app/main.go`
  changes substantively without test changes, then `sourceTouched` is `true` and `tests-sync` triggers.
- **G2 — Opt-in locales:** Given default `locales: ["en"]`, when `"sistemalo"` is classified,
  then `hasDeictic` is `false`; when `locales: ["en", "it"]`, `hasDeictic` is `true`.
- **G3 — Non-bypassable rules:** Given `permission_mode: "bypassPermissions"` and two matching
  `gate_deny` rules where one has `allow_bypass_permissions: false`, when `evaluateTool` runs,
  then the strict rule remains enforced.
- **G4 — Stage-2 timer cleanup:** Given `runStage2Budgeted` resolving before timeout,
  when the promise settles, then its timeout timer is cleared.
- **G5 — UTF-8 byte budget:** Given a multi-byte UTF-8 nudge exceeding `nudgeBudgetBytes`,
  when `runTurn` runs, then the nudge is dropped and not enforced.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Facts & globs | `src/core/facts.ts` |
| Triage & locales | `src/core/triage.ts` |
| Policy, bypass gate & linter | `src/core/policy.ts`, `src/core/lint.ts` |
| Default presets & limits | `src/config/presets.ts`, `src/core/defaults.ts` |
| Turn/tool runner & test recognition | `src/core/orchestrator.ts`, `src/core/test-commands.ts` |

## 9. Open Questions / Discrepancies

- `runTurn` currently uses `classifyOpen` without an active stage-2 LLM call; `runStage2Budgeted`
  remains an optional helper for callers wiring a secondary classifier.

## 10. Related

- SPEC-014 configuration, SPEC-016 persistence, SPEC-019 runtime & CLI DX.
