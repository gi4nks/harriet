# Spec: Make Harriet Git fact collection honor the TTL cache, bound Git subprocess stdout reads, derive `diff_lines` for untracked files / unborn `HEAD`, and normalize paths before glob matching — preserving ADR-0012 performance boundaries and closing the absolute-path bypass of `source_touched` verification nudges.

- **Date**: 2026-12-27 11:18:37 +0000
- **Branch**: flow/o2-i3-i5-i8-make-harriet-git-fac-20261227
- **Status**: Completed (4/4 tasks)

## Goal

Make Harriet Git fact collection honor the TTL cache, bound Git subprocess stdout reads, derive `diff_lines` for untracked files / unborn `HEAD`, and normalize paths before glob matching — preserving ADR-0012 performance boundaries and closing the absolute-path bypass of `source_touched` verification nudges.

## Non-Negotiable Constraints

- Scope is limited to `src/core/facts.rs`, `src/core/policy.rs`, `docs/handbook.md`, and `tests/e2e.rs` only; do not modify any other application code, config, ADR, or `PROGRESS.md`.
- `--bump skip`: no version bump or tag; no new dependencies; zero LLM/network calls in policy evaluation, triage, fact collection, or CLI hooks (ADR-0001).
- Preserve all domain invariants: never touch real user config/ledger/hooks in tests (use temp dirs), `harriet on` always fails open on stdout (`{}` exit `0`, diagnostics on stderr), and `loop-break` sets `allow_bypass_permissions: false`.
- Preserve ADR-0012 boundaries: bounded Git timeout (`git_timeout_ms`, default `1000`), bounded regex cache (`MAX_REGEX_CACHE_ENTRIES = 512`), TTL (`facts_cache_ttl_ms`) + `ledger_len` cache validation with `PostToolUse` invalidation, and graceful degradation to empty facts on Git failure.
- Prefer surgical `edit` calls over full-file rewrites, matching surrounding Rust style, naming, and docs language (English).
- Per-task `Verify:` commands are fast targeted `cargo test` runs; leave `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `make check`, and the full suite to `flow complete`.
- Mark `- [x]` on disk after each task's `Verify:` passes.

## Tasks

- [x] **T1**: Check `facts-<6 hex>.json` TTL and `cached.ledger_len` before spawning the two bounded Git subprocesses in `load_or_collect_git_facts` (`src/core/facts.rs:269-308`), cutting two Git forks per cache hit and writing fresh collected facts on a miss. | Files: `src/core/facts.rs` | Verify: `cargo test core::facts`
- [x] **T2**: Bound child stdout reads by `timeout_ms` (`src/core/facts.rs:59,96-101`) and derive `diff_lines` for untracked files or an unborn HEAD without changing the git timeout invariant. | Files: `src/core/facts.rs` | Verify: `cargo test core::facts::tests::git_subprocess_timeout_degrades_to_empty_facts`
- [x] **T3**: Strip cwd prefixes and normalize `\` → `/` before `matches_any_glob` / `match_glob` (`src/core/facts.rs:109-146,334-345`) and `path_glob` (`src/core/policy.rs:125-129`) so absolute-path `path_glob` cannot bypass `source_touched` verification nudges; document the glob dialect in `docs/handbook.md:26` and add an absolute-path E2E case in `tests/e2e.rs`. | Files: `src/core/facts.rs`, `src/core/policy.rs`, `docs/handbook.md`, `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_path_glob_protection_gate_rewrite_and_declarative_rule_test`
- [x] **T4**: Decide and document bounded regex cache eviction vs `cache.clear()` (`src/core/facts.rs:16-18,26-39`), keeping ADR-0012 performance boundaries (`MAX_REGEX_CACHE_ENTRIES = 512`, no unbounded leak) and unit coverage for cache bounds. | Files: `src/core/facts.rs`, `docs/handbook.md` | Verify: `cargo test core::facts`

## Execution Log

# Progress Log

## Goal
O2 (I3, I5, I8) — Make Harriet Git fact collection honor the TTL cache, bound reads and normalize paths before glob matching, preserving ADR-0012 boundaries (/srv/data/Projects/github/gi4nks/harriet). `--bump skip`: no version bump/tag. Scope: `src/core/facts.rs`, `src/core/policy.rs`, `docs/handbook.md`, `tests/e2e.rs` only; no new dependencies, zero LLM/network calls; leave `make check` to flow complete. Micro-tasks (mark `- [x]` on disk after each Verify): - T1: Check `facts-<6 hex>.json` TTL and `cached.ledger_len` before spawning the two bounded Git subprocesses in `load_or_collect_git_facts` (`src/core/facts.rs:269-308`), cutting two Git forks per cache hit. | Verify: `cargo test core::facts` - T2: Bound child stdout reads by `timeout_ms` (`src/core/facts.rs:59,96-101`) and derive `diff_lines` for untracked files or an unborn HEAD without changing the git timeout invariant. | Verify: `cargo test core::facts::tests::git_subprocess_timeout_degrades_to_empty_facts` - T3: Strip cwd prefixes and normalize `\` → `/` before `matches_any_glob` / `match_glob` (`src/core/facts.rs:109-146,334-345`) so absolute-path `path_glob` cannot bypass `source_touched` verification nudges; document the glob dialect in `docs/handbook.md:26` and add an absolute-path E2E case. | Verify: `cargo test --test e2e e2e_path_glob_protection_gate_rewrite_and_declarative_rule_test` - T4: Decide and document bounded regex cache eviction vs `cache.clear()` (`src/core/facts.rs:16-18,26-39`), keeping ADR-0012 performance boundaries. | Verify: `cargo test core::facts` Full gate `make check` must pass. `flow complete --bump skip -y` archives spec, merges, pushes to `origin` and `github`, `make install` WITHOUT bump.

Next task: done

## T1 — Check `facts-<6 hex>.json` TTL and `cached.ledger_len` before spawning the two bounded Git subprocesses in `load_or_collect_git_facts` (`src/core/facts.rs:269-308`), cutting two Git forks per cache hit and writing fresh collected facts on a miss. [2026-12-27 11:08:13]
- **Verify**: `cargo test core::facts` passed (auto-verified by `flow`).

## T2 — Bound child stdout reads by `timeout_ms` (`src/core/facts.rs:59,96-101`) and derive `diff_lines` for untracked files or an unborn HEAD without changing the git timeout invariant. [2026-12-27 11:12:42]
- **Verify**: `cargo test core::facts::tests::git_subprocess_timeout_degrades_to_empty_facts` passed (auto-verified by `flow`).

## T3 — Strip cwd prefixes and normalize `\` → `/` before `matches_any_glob` / `match_glob` (`src/core/facts.rs:109-146,334-345`) and `path_glob` (`src/core/policy.rs:125-129`) so absolute-path `path_glob` cannot bypass `source_touched` verification nudges; document the glob dialect in `docs/handbook.md:26` and add an absolute-path E2E case in `tests/e2e.rs`. [2026-12-27 11:17:24]
- **Verify**: `cargo test --test e2e e2e_path_glob_protection_gate_rewrite_and_declarative_rule_test` passed (auto-verified by `flow`).

## T4 — Decide and document bounded regex cache eviction vs `cache.clear()` (`src/core/facts.rs:16-18,26-39`), keeping ADR-0012 performance boundaries (`MAX_REGEX_CACHE_ENTRIES = 512`, no unbounded leak) and unit coverage for cache bounds. [2026-12-27 11:18:36]
- **Verify**: `cargo test core::facts` passed (auto-verified by `flow`).
