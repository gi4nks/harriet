# Harriet Handbook

Harriet is a deterministic policy engine and stateful verification hook layer for coding agents. It is distributed as a single pure-Rust binary (`harriet`) with zero runtime dependencies and zero LLM calls.

## Core Principles

1. **The model proposes; Harriet decides.** Policy evaluation, fact derivation, budgets, and audit logs live outside the model.
2. **Fail-open hooks.** `harriet on` always prints valid JSON on `stdout` (`{}` when passing or on malformed input) and exits `0`, emitting diagnostics on `stderr`.
3. **Unbypassable loop protection.** `loop-break` sets `allow_bypass_permissions: false` and blocks after 3 identical tool failures even when `permission_mode == "bypassPermissions"`.
4. **Observe mode.** Set `mode: observe` or `HARRIET_MODE=observe` to downgrade all decisions to `pass` while still recording matched rules in the ledger.

## Configuration Layering & Strict Schema

Harriet uses `#[serde(deny_unknown_fields)]` across all config structs to catch typos immediately, and merges partial overlays in this order:

1. Built-in defaults (`safety`, `verification` presets)
2. First existing global config (`HARRIET_CONFIG`, `HARRIET_CONFIG_DIR`, `HARRIET_HOME`, `$XDG_CONFIG_HOME/harriet/`, `~/.config/harriet/`, or legacy `~/.harriet/rules.yaml`)
3. First existing project config (`.harriet.yaml`, `.harriet.yml`, `.harriet.json`, `rules.yaml`)
4. `HARRIET_MODE=observe` environment override

- Omitted fields in a project config inherit values from the global config/defaults.
- Explicitly setting `extends: []` clears the default presets.
- User configuration in `~/.harriet/rules.yaml` is never overwritten by `harriet init`.

## Rules, Actions & Budgets

### Conditions (`when`)
- `event`, `tool`, `arg_match` (regex), `path_glob` (full `**` glob matcher for `Edit`/`Write` file paths)
- Stateful & Git facts: `same_failure_gte`, `edits_since_test_gte`, `completion_claim`, `verification_missing`, `source_touched`, `substantive`, `tests_untouched`, `specs_present`, `specs_untouched`, `changelog_untouched`
- Prompt triage: `intent`, `prompt_tokens_lte`, `prompt_has_deictic`

### Actions (`then`)
- `gate_deny`: Blocks tool execution (`Band::Block`).
- `gate_rewrite`: Rewrites tool arguments using `rewrite_pattern` + `rewrite_replace` (emitted as `updatedInput: { command }` on Claude Code/Codex/Antigravity and `rewrittenArgs` in `harriet eval`).
- `stop_veto`: Blocks premature completion claims, capped by `limits.maxContinuations`.
- `inject_nudge` / `inject_context` / `require_clarify`: Injects guidance capped by `limits.nudgeBudgetBytes` with per-session deduplication.
- `log_only`: Records the match without intervening.

### Facts Caching & Session Continuity
- Git diff/status facts (`git diff --numstat`) are cached per working directory with a configurable TTL (`limits.factsCacheTtlMs`, default `3000` ms) and automatically invalidated when `.git/index` or `.git/HEAD` changes.
- `SessionStart` and `PostCompact` hooks automatically restore an open-state summary (edits, failures, last test, active nudges) within `limits.openStateMaxChars`.

## Testing & Diagnostics

- **Declarative rule tests**: Create `.harriet-tests.yaml` and run `harriet test [file]` to assert `band`, `decision`, `matched_rule`, and `rewritten_args` for each scenario.
- **Explainability**: Run `harriet explain <rule-id> ...` or `harriet eval --explain ...` to inspect every condition of a rule against derived turn facts.
- **Linting**: Run `harriet lint` to validate `arg_match` and `rewrite_pattern` regexes and catch duplicate rule IDs.

## Host Integrations

- **Claude Code / Codex / Antigravity**: Install hooks safely with `harriet install --host <host> [--target <path>]` (and remove with `harriet uninstall --host <host>`). Unrelated user hooks in the target JSON file are preserved.
- **OpenCode / Pi**: Thin TypeScript shim calling `harriet on --host opencode|pi <event>` (see `docs/examples/opencode-plugin.ts`, `docs/examples/pi-extension.ts`).
- **Lens**: Calls `harriet eval` for canonical JSON (`decision`, `band`, `actions`).

## Ledger & Retention

- Events are appended as JSONL rows under `HARRIET_STATE_DIR` (default `~/.harriet/ledger/`).
- Inspect and filter with `harriet log [n] [--session <id>] [--host <host>] [--band <band>] [--json]`.
- Prune old entries with `harriet log --prune <days>`.
- View session state and aggregates with `harriet status --session <id>` and `harriet stats`.
