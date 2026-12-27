# Changelog

All notable changes to Harriet are documented here. This project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.1] (2026-12-24)

### Highlights

* **Explainability and audit trail**: `harriet explain` / `harriet eval --explain` now report all 17 condition fields, and ledger rows carry `schema_version` and `observed_only` so observe-mode matches are distinguishable.
* **Unbypassable safety**: every `safety` preset rule and `loop-break` deny even under `bypassPermissions`; open-state restoration on `SessionStart`/`PostCompact` is bounded, UTF-8-safe, observe-aware, and audited.
* **Bounded hot-path performance**: configurable Git subprocess timeout (`gitTimeoutMs`), bounded compiled-regex cache, bounded per-event ledger scan (`ledgerScanMaxRows`), optional automatic shard pruning (`autoPruneDays`), and TTL/`ledger_len`-gated Git facts caching.
* **Safe installer and strict config**: atomic hook/shim writes with ownership markers and `--force` opt-in, fail-closed config resolution with fail-open hook output, and corrected documentation, ADRs, and examples.

* 3421288 chore(flow): complete remaining changes
* 3461d55 feat(flow): T5 — Write `docs/adr/0012-harriet-performance-boundaries.md` in English with standard ADR sections documenting deliberate performance and consistency boundaries: bounded per-event ledger scan (`read_recent_rows` with `ledger_scan_max_rows`) plus configurable `auto_prune_days`, eventual Git fact consistency under TTL/ledger-length cache invalidation, cached compiled regexes, and `gate_rewrite` `updatedInput` limited to `command`; add ADR-0012 to the `CONTEXT.md` ADR index under 100 lines.
* e8866f2 feat(flow): T4 — Fix `docs/handbook.md` and `README.md` to match code: facts cache invalidation (TTL `limits.factsCacheTtlMs` / `ledger_len` change / `PostToolUse` `invalidate_facts_cache`, not `.git/index`/`.git/HEAD` mtime), `require_clarify` as `Band::Block` with no nudge byte budget, `harriet test` expectation fields (`expect_band`, `expect_rule`, `expect_rewrite`), and all 5 install hosts (`claude-code`, `codex`, `antigravity`, `opencode`, `pi`) including shim safety.
* 581ec93 feat(flow): T3 — Correct `docs/adr/0004-ledger-append-only.md` and `CONTEXT.md` to state the real ledger format: daily shards `day-<unix_secs/86400>.jsonl`, epoch-seconds `ts`, and tolerant skip of malformed/blank lines when reading; update the `CONTEXT.md` ADR index while keeping it under 100 lines.
* c9825b4 feat(flow): T2 — Add backward-compatible `schema_version` (optional with default `1` on new rows, tolerant default on deserialization of old rows) and `observed_only` (`#[serde(default)]`, false) to `LedgerRecord` in `src/core/ledger.rs`; populate both from `decision.observed_only` in `process_event` in `src/runtime/host_runtime.rs` so observe-mode matches are distinguishable in the audit trail; update existing `LedgerRecord` struct literals in test fixtures only (`src/core/ledger.rs`, `src/core/policy.rs`) and add a unit test for old-row deserialization.
* 2f54e5e feat(flow): T1 — Refactor `rule_matches` and `explain_rule` in `src/core/policy.rs` to share one condition evaluator returning the per-field outcome (name, expected, actual, ok), so `harriet explain` / `eval --explain` report all 17 `RuleWhen` fields — including `specs_present`, `tests_untouched`, `specs_untouched`, `changelog_untouched`, `prompt_tokens_lte`, and `prompt_has_deictic` — without altering match semantics; add E2E assertions in `tests/e2e.rs` covering the newly explained fields.
* 9eb1ade chore(flow): complete remaining changes
* 24fb1ae feat(flow): T4 — Remove the four dead `HarrietLimitsConfig` fields (`clarify_deictic_tokens`, `feature_report_max_chars`, `patch_lines`, `same_failure_limit`) and their occurrences in `.harriet.yaml` and `docs/examples/harriet.full.yaml`; keep `gitTimeoutMs`, `factsCacheTtlMs`, `maxContinuations`, `openStateMaxChars`, `nudgeBudgetBytes`, and the new `ledgerScanMaxRows` / `autoPruneDays`; add a schema unit test confirming the new defaults and rejection of the removed keys under `deny_unknown_fields`.
* ee9043c feat(flow): T3 — Bound hot-path ledger work without breaking dedup or streak semantics: add `ledger_scan_max_rows: usize` (default 5000, camelCase `ledgerScanMaxRows`) and `auto_prune_days: u64` (default 0 = disabled, camelCase `autoPruneDays`) to `HarrietLimitsConfig`; implement `read_recent_rows(base_dir, max_rows)` in `src/core/ledger.rs` returning at most `max_rows` newest rows in chronological order across day shards (0 -> empty); replace `read_all_rows` with `read_recent_rows(&state_dir, limits.ledger_scan_max_rows)` in `process_event` and call `prune_ledger(&state_dir, limits.auto_prune_days)` when `auto_prune_days > 0`, leaving `harriet log` and `stats` on `read_all_rows`; add unit tests for `read_recent_rows` bounds and chronological ordering.
* 16b9aa1 feat(flow): T2 — Cache compiled `Regex` instances across hook evaluations using a `thread_local!` (or `OnceLock`) bounded pattern cache shared by `rule_matches`, `evaluate_rules` rewrites, `match_glob`, and `is_test_command`; preserve invalid-regex behavior (invalid patterns never match and never rewrite); add a unit test asserting repeated evaluations reuse compiled patterns (cache hit / stable cache size without recompilation).
* 6b5fbb2 feat(flow): T1 — Honor `limits.git_timeout_ms` (default 1000) on git subprocesses: add `git_touched_files_with_timeout(cwd, timeout_ms)` and `git_diff_lines_with_timeout(cwd, timeout_ms)` in `src/core/facts.rs` that spawn the child, wait with a `timeout_ms` bound, kill and wait on timeout, emit a stderr diagnostic, and degrade to empty facts (`Vec::new()` / `0`); keep `git_touched_files(cwd)` and `git_diff_lines(cwd)` as thin wrappers calling the new helpers with 1000 ms; thread `cfg.limits.git_timeout_ms` through `load_or_collect_git_facts` / `collect_facts` so both git calls use the configured limit; add a unit test covering the timeout path (e.g. `git_timeout_ms: 0` or a fast-bound assertion that verifies termination + stderr diagnostic + empty facts).
* af84885 chore(flow): complete remaining changes
* f5325ec feat(flow): T3 — Write `docs/adr/0011-unbypassable-safety-and-bounded-open-state.md` (English, standard ADR sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting unbypassable safety gates under `bypassPermissions` and bounded/UTF-8-safe, observe-aware, ledger-audited open-state restoration, and add its entry to the `CONTEXT.md` ADR index while staying under 100 lines.
* 6b85082 feat(flow): T2 — In the `SessionStart`/`PostCompact` branch of `process_event`, apply `limits.nudge_budget_bytes` with UTF-8-safe truncation to `open_state`, skip injection when `loaded.config.mode == HarrietMode::Observe` (returning a pass decision with `observed_only: true`), and append a ledger row (`rule_id: Some("open-state-restore")`, `action: "inject_context"`, `bytes_injected` set to injected bytes, `band: "pass"` to avoid recursive `compile_open_state` accumulation) so restoration is bounded and auditable; extend `e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` with observe-mode, budget/UTF-8 truncation, and ledger-row assertions.
* ef0ce2c feat(flow): T1 — Set `allow_bypass_permissions: Some(false)` on every rule in the `safety` preset (`deny-destructive-shell`, `deny-env-read`, `deny-env-read-tool`, `deny-git-destructive`, `deny-force-push`, `dependency-review`) so destructive shell, `.env` read, destructive git, and force push still deny under `permission_mode: bypassPermissions`; extend `e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass` in `tests/e2e.rs` to assert both `deny-destructive-shell` and `loop-break` deny with bypass enabled, and add a preset unit assertion covering all safety rules.
* 8b76ada chore(flow): complete remaining changes
* 131a33a feat(flow): T3 — Update `docs/adr/0005-safe-installer.md` to document the shim ownership marker, `--force`, and atomic writes, keeping `CONTEXT.md` in sync (English, within context limits).
* 23ea75a feat(flow): T2 — Write modified host JSON via a temporary file in the target's parent directory followed by `fs::rename` (atomic replace), tighten `entry_is_harriet` ownership detection to avoid substring false positives, and add E2E/unit tests for install idempotency, unrelated-hook preservation, `--force` overwrite, and refusing to overwrite or delete a foreign `opencode`/`pi` shim.
* 46b0e3c feat(flow): T1 — Add `--force` to `Commands::Install` in `src/main.rs` and pass it to `install_host_hooks`; for `opencode`/`pi`, refuse to overwrite an existing target unless its contents contain the marker `// Generated by harriet install` or `force` is true, and make `uninstall_host_hooks` remove the shim only when that marker is present.
* 703d1e1 chore(flow): complete remaining changes
* e9c94a5 feat(flow): T3 — Record ADR-0010 (English, standard sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting fail-closed config resolution with fail-open hook output, and add it to the `CONTEXT.md` ADR index keeping `CONTEXT.md` under 100 lines
* 5a8972d feat(flow): T2 — In `load_effective_config` (`src/config/schema.rs`), return `Err(e)` on unknown preset names instead of pushing a warning and returning empty rules; keep `harriet on` stdout `{}` exit 0 with the diagnostic on stderr via the existing `process_event` error path while `doctor`, `lint`, `rules`, and `status` exit non-zero; add an E2E test in `tests/e2e.rs` covering both behaviors
* e829894 feat(flow): T1 — Replace `preset:` prefixes in `.harriet.yaml` `extends` with bare preset names (`safety`, `verification`, `spec-driven`) and add a regression E2E test in `tests/e2e.rs` asserting `harriet doctor` run from this repository root reports `>0` active rules including `deny-destructive-shell` and `loop-break`
* 68c55f8 chore(flow): complete remaining changes
* a1cf68b feat(flow): T4 — Rewrite `CONTEXT.md` via replace-don't-append so it stays <100 lines / <2000 tokens and reflects the audited state: add ADR-0008 and ADR-0009 to the ADR index, mention daily-sharded ledger files in the `src/core/ledger.rs` bullet, and confirm every architecture bullet, shared-helper entry, and invariant matches the code (CLI list, adapters, presets, `serialize_canonical` for `harriet eval`); no other sections change.
* 6817cf3 feat(flow): T3 — Create ADR-0009 documenting bounded, deduplicated nudges: per-fact `nudge_facts_signature` dedup (default) with `dedupe_scope: session` legacy and `none` opt-outs, `nudge_budget_bytes` UTF-8-safe message truncation, `max_continuations` stop-veto cap, and `bytes_injected`/`signature` ledger recording; standard sections, Status Accepted, Scope/Files citing `src/core/policy.rs`, `src/core/ledger.rs`, `src/config/schema.rs`.
* 9aa717f feat(flow): T2 — Create ADR-0008 documenting deterministic prompt triage and graduated response bands: `triage_prompt`/`TurnFacts` facts (token count, EN/IT deictic detection, intent classification, completion claims), `Band::Pass/Nudge/Block` graduated enforcement in `evaluate_rules`, and open-state restoration via `compile_open_state` on `SessionStart`/`PostCompact` in `src/runtime/host_runtime.rs`; standard sections, Status Accepted, Scope/Files citing `src/core/triage.rs`, `src/core/policy.rs`, `src/runtime/host_runtime.rs`, `src/core/ledger.rs`.
* 49ec167 feat(flow): T1 — Update ADR-0004 (`docs/adr/0004-ledger-append-only.md`) to match the actual ledger implementation: daily-sharded JSONL files (`ledger_file_path` → `day-<YYYYMMDD>.jsonl`), `prune_ledger(base_dir, keep_days)` removing whole day files by day number, `read_all_rows` aggregating all `.jsonl` files, and the `signature`/`bytes_injected` record fields; keep standard sections and Accepted status.
* ce64c65 ci(release): align release workflow with flow
* 0f31746 chore(flow): complete remaining changes
* 6fe0b17 feat(flow): T4 — Update `CONTEXT.md` via replace-don't-append edits only: fix the stale adapter bullet (remove nonexistent `lens`, state canonical JSON serves `harriet eval`), correct the facts bullet to "Git `--porcelain` touched files and `--numstat` diff-line facts", and add a short "## ADR Index" section listing ADRs 0001–0007 with one-line titles; keep the file under 100 lines.
* ec1e774 feat(flow): T3 — Fix the two outdated ADR details with surgical edits: in `docs/adr/0003-fail-open-hook-protocol.md` replace the incorrect claim that `updatedInput` is emitted "for hosts that support it (e.g., Pi)" with the actual behavior (`updatedInput` is emitted for claude-code, codex, and antigravity; opencode/pi receive the canonical JSON verdict); in `docs/adr/0004-ledger-append-only.md` replace "The cache is ephemeral process state only" with the actual behavior (facts are cached as per-cwd `facts-<sha256>.json` files in the cache directory, invalidated by TTL expiry, ledger-length change, and `PostToolUse` events).
* d828b46 feat(flow): T2 — Create ADR 0007 "Declarative Rule Testing via .harriet-tests.yaml" documenting the implemented decision that policy rule behavior is asserted through declarative YAML/JSON suites run by `src/core/rule_test.rs` (`load_test_suite`, `run_test_suite`, `harriet test`) instead of hand-written Rust assertions, reusing `evaluate_rules`/triage facts; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections.
* 66ab6c7 feat(flow): T1 — Create ADR 0006 "Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation" documenting the implemented decision that `src/runtime/host_runtime.rs` normalizes all host events into one canonical `NormalizedEvent`/`PolicyDecision` pipeline while `src/adapters/mod.rs` (`parse_host_payload`, `serialize_host_decision`, `serialize_canonical`, `VALID_HOSTS`) is the only host-aware layer; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections.
* b5cd109 chore(flow): complete remaining changes
* 63b1392 feat(flow): T3 — Create ADR 0003 (fail-open adapter/hook protocol: stdout `{}` exit 0, diagnostics on stderr; loop-break never bypassable) and ADR 0004 (append-only JSONL ledger with pruning + fact TTL cache).
* 2990547 feat(flow): T2 — Create ADR 0001 (deterministic policy core: zero LLM/network in eval/triage/facts) and ADR 0002 (strict config layering: deny_unknown_fields, explicit `extends: []`, `HARRIET_MODE` presets).
* b84d6fb feat(flow): T1 — Populate `CONTEXT.md` with Architecture, Shared Helpers (reuse first), and Domain Invariants (<100 lines, English) based on the provided Repository Context draft, trimming to fit limits.
* 78021e5 feat(flow): T1 — In `src/core/policy.rs`, replace `msg.chars().take(remaining).collect()` (line ~244) with a byte-safe UTF-8 boundary slice: iterate backwards from `remaining` to find the last valid `char_boundary` and slice `&msg[..boundary]`. Add unit test `nudge_budget_truncates_on_utf8_boundary` that builds a nudge message containing multi-byte chars (e.g., `café — ñ`), sets `nudge_budget_bytes` to a value that falls mid-character, then asserts the truncated message is valid UTF-8 and `.len()` ≤ budget.
* 77bd1f0 chore(flow): complete remaining changes
* 8aa6135 feat(flow): T1 — Implementare parsing rename in `git_touched_files` per estrarre solo il path dopo `->` dalle entry `R old -> new`, e aggiornare `git_diff_lines` per usare `git diff --numstat HEAD` invece di `git diff --numstat` per includere anche le modifiche staged
* c835ed0 chore(flow): complete remaining changes
* 5f4aa80 chore(flow): complete remaining changes


## [1.0.0] (2026-12-02)

* b2304e6 feat!: rewrite Harriet in pure Rust with hook installer, gate_rewrite, rule testing, explain, and ledger retention
* 8425d7b fix(release): default workflow to automatic baseline detection
* ef33058 feat(release): add workflow-driven semantic releases
* 47a063f feat: ship cross-host guardrails and lifecycle adapters
* 263c94c fix(core): reset failure streak on success, skip redundant git calls, and scope spec rules
* 63b327e fix(ci): skip unsupported Gitea artifact upload
* 060d427 ci: add Gitea quality workflow
* ac02551 feat(release): add semantic versioning workflow
* d0437a8 docs: consolidate Harriet handbook and specs
* 436d3f5 feat: make policy rules configurable and inspectable
* f33bfe1 chore: publish complete sanitized Harriet history
* 0310321 docs: remove redundant Harriet documents
* 12b1170 docs: record Harriet repository publication
* 5c80b7f docs: add Gitea repository URL
* 9e1f835 feat: establish Harriet repository baseline
* ae529e0 feat: prepare Harriet standalone repository
* 535c9c2 docs: baseline specs SPEC-001..012 for harness (spec-driven, path:line evidence)
* c92525c fix: goal+progress context projection and redundant goal_spec no-op detection
* b9b7f2d feat: policy gate, onTurn progress callback and consumable package
* b03250e feat: harden harness core — structured escalation, real budgets, constraints, oMLX adapter


## [0.2.0] (2026-12-02)

### Added
- **Safe hook installer/uninstaller (`src/installer.rs`)**: `harriet install --host <claude-code|codex|antigravity> [--target <path>]` and `harriet uninstall` idempotently merge/remove Harriet hooks while preserving unrelated user hooks.
- **End-to-end `gate_rewrite`**: `rewrite_pattern` and `rewrite_replace` in `then` (validated by `harriet lint`), emitted as `updatedInput: { command }` on Claude Code/Codex/Antigravity and `rewrittenArgs` in canonical `harriet eval` JSON.
- **Declarative rule testing (`src/core/rule_test.rs`)**: `harriet test [file]` (default `.harriet-tests.yaml`) asserting `band`, `decision`, `matched_rule`, and `rewritten_args`.
- **Ledger filtering & retention**: `harriet log [n] [--session <id>] [--host <host>] [--band <band>] [--json] [--prune <days>]`.
- **File-level `Edit`/`Write` path protection**: `path_glob` condition with full `**` glob matching.
- **Explainability**: `harriet explain <rule-id>` and `harriet eval --explain`.
- **Architectural upgrades**: strict `#[serde(deny_unknown_fields)]` schema validation, `git diff --numstat` + TTL facts cache (`factsCacheTtlMs`), `maxContinuations` & `nudgeBudgetBytes` enforcement, and `SessionStart`/`PostCompact` open-state restoration.

### Fixed
- **Config layering (`src/config/schema.rs`)**: `PartialHarrietConfig` preserves inherited global fields when omitted in project config and allows explicit `extends: []` to clear default presets.
- **SemVer tooling (`Makefile`, `scripts/bump-version.py`)**: added `version`, `check`, `bump-*`, and `release-dry-run` targets, and fixed `CHANGELOG.md` insertion under `## [Unreleased]`.

## [0.1.0] (2026-12-02)

### Changed
- **Pure-Rust rewrite**: replaced the Node.js/TypeScript runtime with a single zero-C Rust binary (`Cargo.toml`) for ~2–4 ms hook startup latency.
- **Configuration & Presets (`src/config/`)**: YAML/JSON schema layering across global (`HARRIET_CONFIG`, XDG, `~/.harriet/rules.yaml`) and project (`.harriet.yaml`/`.harriet.json`) configs with `safety`, `verification`, `spec-driven`, `clarify`, and `artifacts` presets.
- **Deterministic Core (`src/core/`)**: Git + ledger fact derivation, locale-aware triage, append-only JSONL ledger, rule linting, `HARRIET_MODE=observe`, and unbypassable `loop-break` (`allow_bypass_permissions: false`).
- **Adapters & CLI (`src/adapters/`, `src/main.rs`)**: stdin/stdout hook support for `codex`, `claude-code`, `antigravity`, `opencode`, and `pi`, canonical `harriet eval` output for `lens`, plus `init`, `on`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`, and `version`.
- **CI/CD & Tooling**: added `Makefile` + `scripts/bump-version.py` SemVer automation, `.github/workflows/{ci,release}.yml`, `.gitea/workflows/ci.yml`, and full E2E binary integration tests (`tests/e2e.rs`).
