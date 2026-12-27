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
- `event`, `tool`, `arg_match` (regex), `path_glob` (`**` glob matcher for `Edit`/`Write` file paths; dialect: `**/` matches zero or more directories, `**` matches any characters, `*` and `?` do not cross `/`, all other regex metacharacters are literal, patterns are anchored; there is no negation, character class, or brace expansion. Both pattern and path are normalized before matching: `\` becomes `/`, an exact cwd prefix and leading `./` are stripped, and duplicate `/` are collapsed, so absolute cwd-relative paths cannot bypass `path_glob` or `source_touched` verification facts; absolute paths outside cwd never match relative patterns)
- Stateful & Git facts: `same_failure_gte`, `edits_since_test_gte`, `completion_claim`, `verification_missing`, `source_touched`, `substantive`, `tests_untouched`, `specs_present`, `specs_untouched`, `changelog_untouched`
- Prompt triage: `intent`, `prompt_tokens_lte`, `prompt_has_deictic`

### Actions (`then`)
- `gate_deny`: Blocks tool execution (`Band::Block`).
- `gate_rewrite`: Rewrites tool arguments using `rewrite_pattern` + `rewrite_replace` (emitted as `updatedInput: { command }` on Claude Code/Codex/Antigravity and `rewrittenArgs` in `harriet eval`).
- `stop_veto`: Blocks premature completion claims, capped by `limits.maxContinuations`.
- `inject_nudge` / `inject_context`: Injects guidance capped by `limits.nudgeBudgetBytes` with per-session deduplication.
- `require_clarify`: Blocks the turn (`Band::Block`) and asks for clarification; unlike nudges, it is not subject to `limits.nudgeBudgetBytes`.
- `log_only`: Records the match without intervening.

### Facts Caching & Session Continuity
- Git status (`git status --porcelain`) and diff-line (`git diff --numstat HEAD`) facts are cached per working directory with a configurable TTL (`limits.factsCacheTtlMs`, default `3000` ms). A cached entry is reused only while its TTL has not expired and the ledger length (`ledger_len`) is unchanged; `PostToolUse` events explicitly call `invalidate_facts_cache` so tool outcomes refresh facts immediately. Invalidation is driven by TTL, ledger-length changes, and `PostToolUse`, not by `.git/index` or `.git/HEAD` mtimes.
- `SessionStart` and `PostCompact` hooks automatically restore an open-state summary (edits, failures, last test, active nudges) within `limits.openStateMaxChars`.
- **Regex cache**: `cached_regex` keeps compiled regexes in a bounded per-thread LRU cache (`MAX_REGEX_CACHE_ENTRIES = 512`) shared by glob matching, condition evaluation, and `gate_rewrite`. Invalid patterns are never cached; at capacity only the least-recently-used entry is evicted (no wholesale `clear()` that would trigger a recompilation storm), and evicted `Arc<Regex>` values are dropped so compiled regex memory stays bounded.

## Testing & Diagnostics

- **Declarative rule tests**: Create `.harriet-tests.yaml` (or JSON) and run `harriet test [file]`; each case asserts `expect_band` (`pass`/`nudge`/`block`), optional `expect_rule` (matching rule ID), and optional `expect_rewrite` (expected rewritten command).
- **Explainability**: Run `harriet explain <rule-id> ...` or `harriet eval --explain ...` to inspect every condition of a rule against derived turn facts.
- **Linting**: Run `harriet lint` to validate `arg_match` and `rewrite_pattern` regexes and catch duplicate rule IDs.

## Host Integrations

All five hosts are supported by `harriet install --host <host> [--target <path>]` and `harriet uninstall --host <host> [--target <path>]`:

- **Claude Code / Codex / Antigravity**: Idempotently merge Harriet hook entries into the host's JSON config; unrelated user hooks are preserved, and `uninstall` removes only Harriet-owned entries.
- **OpenCode / Pi**: Install a thin TypeScript shim (default `.opencode/plugins/harriet.ts` or `.pi/extensions/harriet.ts`) calling `harriet on --host opencode|pi <event>` (see `docs/examples/opencode-plugin.ts`, `docs/examples/pi-extension.ts`). Shim safety: install refuses to overwrite a file without the `// Generated by harriet install` marker unless `--force` is passed, and uninstall always refuses to remove such a file. All hook and shim writes are atomic.
- **Lens**: Calls `harriet eval` for canonical JSON (`decision`, `band`, `actions`).

## Ledger & Retention

- Events are appended as JSONL rows under `HARRIET_STATE_DIR` (default `~/.harriet/ledger/`).
- Inspect and filter with `harriet log [n] [--session <id>] [--host <host>] [--band <band>] [--json]`.
- Prune old entries with `harriet log --prune <days>`.
- View session state and aggregates with `harriet status --session <id>` and `harriet stats`.
