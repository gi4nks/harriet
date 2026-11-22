# SPEC-ISSUES — Harriet cross-cutting findings

Historical and resolved discrepancies tracked across Harriet's host policy engine,
configuration layer, persistence, adapters, and release tooling.

## Resolved issues

- **ISSUE-010 — Codex Stop context used an unsupported output shape** — **Fixed 2026-09-28**:
  `Stop` serializes context as `{ decision: "block", reason }` (`src/adapters/codex.ts`).
- **ISSUE-011 — Successful test commands did not clear `test-after-edits`** — **Fixed 2026-10-11**:
  `post_bash` records `test_run` for recognized passing test commands, including Make test targets
  (`src/core/test-commands.ts`, `src/adapters/codex.ts`).
- **ISSUE-012 — Codex PostCompact emitted an unsupported output field** — **Fixed 2026-10-10**:
  `PostCompact` emits `{}`; post-compaction state restores through `SessionStart(source=compact)`
  (`src/adapters/codex.ts`).
- **ISSUE-013 — No disabled-only rule override** — **Fixed 2026-10-19**:
  `enabled: false` removes a rule by ID (`src/config/schema.ts`, `src/core/rule-source.ts`).
- **ISSUE-014 — Project policy discovery differed by host** — **Fixed 2026-10-19**:
  all adapters resolve presets → global → project config through `src/config/rules.ts`.
- **ISSUE-015 — Active policy and ledger were hard to inspect** — **Fixed 2026-10-19**:
  added `harriet rules` and `harriet log` (`src/cli/harriet.ts`).
- **ISSUE-016 — Nudge budget used UTF-16 code units** — **Fixed 2026-10-19**:
  `runTurn` measures and enforces UTF-8 byte lengths (`src/core/orchestrator.ts`).
- **ISSUE-017 — No consistent version/release contract** — **Fixed 2026-10-19**:
  added SemVer helper, release script, and CI tag checks (`SPEC-018`).
- **ISSUE-018 — `trailingSameFailures` ignored intervening successful runs** — **Fixed 2026-10-30**:
  successful `tool_result` and passing `test_run` rows reset the trailing failure streak (`src/core/facts.ts`).
- **ISSUE-019 — Redundant fact collection and Git subprocesses on pre-tool events** — **Fixed 2026-10-30**:
  pre-tool gates use `includeGit: false` (`src/cli/harriet.ts`, `src/runtime/host-runtime.ts`).
- **ISSUE-020 — Hardcoded repo paths and spec rules leaked into unrelated repos** — **Fixed 2026-10-30**:
  workspace-neutral wording and `specs_present: true` guard (`src/config/presets.ts`, `src/core/facts.ts`).
- **ISSUE-021 — `# extends: defaults` failed when preceded by header comments** — **Fixed 2026-11-21**:
  `parseYaml` scans all leading comment lines for `# extends: defaults` and supports full block YAML
  and JSON configurations (`src/config/yaml.ts`, `src/config/schema.ts`).
- **ISSUE-022 — Dual runtime split & personal coupling** — **Fixed 2026-11-21**:
  archived the experimental embedded goal engine WIP on `backup/embedded-engine-wip`, moved spec/clarify/HTML
  and Italian NLP heuristics behind opt-in presets/locales, switched storage defaults to XDG directories,
  and standardized `[harriet:<ruleId>]` tags (`src/config/{presets,paths,schema}.ts`).
- **ISSUE-023 — `bypassPermissions` suppressed `loop-break`, stale cache & adapter parity gaps** — **Fixed 2026-11-21**:
  added `allow_bypass_permissions: false` before category selection (`src/core/policy.ts`), added TTL +
  ledger-size cache invalidation (`src/core/facts-cache.ts`), merged multi-nudges in Codex, fixed Pi/OpenCode
  stateful parity, introduced `HostRuntime`, `claude-code`, and `antigravity` adapters, and added
  `init`/`eval`/`doctor`/`stats` (`SPEC-019`).

## Issue-to-spec map

| Issue | Spec | Status |
|---|---|---|
| 010–012 | SPEC-013 | ✅ Fixed |
| 013–015, 021 | SPEC-014 | ✅ Fixed |
| 016, 020, 022 | SPEC-015 | ✅ Fixed |
| 018–019, 023 | SPEC-016 / SPEC-017 / SPEC-019 | ✅ Fixed |
| 017 | SPEC-018 | ✅ Fixed |
