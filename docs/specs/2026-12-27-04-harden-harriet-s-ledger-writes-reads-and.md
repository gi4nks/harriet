# Spec: Harden Harriet's ledger writes/reads and installer atomicity (O4 + O5 + O6, issues I6, I7, I8, I10) while preserving ADR-0004 crash tolerance and ADR-0005 hook preservation: single-write append rows, visible corrupt-line diagnostics, bounded offline ledger reads, symlink-safe and parent-dir-fsynced installer writes, ownership-scoped `antigravity` uninstall, and hermetic E2E coverage.

- **Date**: 2026-12-27 11:26:17 +0000
- **Branch**: flow/o4-o5-o6-i6-i7-i8-i10-harden-har-20261227
- **Status**: Completed (5/5 tasks)

## Goal

Harden Harriet's ledger writes/reads and installer atomicity (O4 + O5 + O6, issues I6, I7, I8, I10) while preserving ADR-0004 crash tolerance and ADR-0005 hook preservation: single-write append rows, visible corrupt-line diagnostics, bounded offline ledger reads, symlink-safe and parent-dir-fsynced installer writes, ownership-scoped `antigravity` uninstall, and hermetic E2E coverage.

## Non-Negotiable Constraints

- Scope of code changes: `src/core/ledger.rs`, `src/installer.rs`, `tests/e2e.rs` only (offline consumer alignment must be achieved inside `src/core/ledger.rs` without editing `src/main.rs`); no new dependencies; `--bump skip` (no version bump/tag).
- Preserve all `AGENTS.md` invariants: zero LLM/network calls, no real user config/ledger/hooks in tests (temp dirs only), `harriet on` always fails open (`{}` exit 0, diagnostics on stderr), `loop-break` never bypassable.
- ADR-0004 crash tolerance stays tolerant (skip malformed lines, never fail closed); ADR-0005 keeps exact command-shape ownership detection and unrelated-user-hook preservation.
- Prefer surgical `edit` over full-file rewrites; keep changes consistent with surrounding Rust style.
- Do not edit `PROGRESS.md` (flow-managed), `Cargo.toml`/`Cargo.lock`, or historical specs; do not put `make check` or whole-repo clippy/fmt lints in per-task `Verify:`; leave global lint/format/full-suite checks to `flow complete`.
- All documentation and ADR updates in English.

## Tasks

- [x] **T1**: In `src/core/ledger.rs`, encode each `LedgerRecord` once (including trailing newline) and issue a single `write_all` in `append_row` (`:52-63`); emit a stderr diagnostic for skipped non-blank corrupt lines in `read_rows` and `read_recent_rows` (`:73-77,119-125`) while keeping tolerant skipping; align offline `read_all_rows` consumers with the `ledger_scan_max_rows` default (5000 from `src/config/schema.rs:146`, used by eval/explain/log/status/stats at `src/main.rs:294,349,536,574,594`) by bounding `read_all_rows` via `read_recent_rows` inside `src/core/ledger.rs`; add unit tests for single-write append, corrupt-line tolerance, and the row cap. | Files: `src/core/ledger.rs`, `src/main.rs`, `src/config/schema.rs` | Verify: `cargo test core::ledger`
- [x] **T2**: In `src/installer.rs`, use `fs::symlink_metadata` to detect symlinked shim and host config targets before install/uninstall (`:142-150,239-253`) and refuse them with a clear error so dotfile-managed symlinks are never silently replaced or followed; fsync the parent directory after `fs::rename` in `write_atomic` (`:20-57`), cleaning up the temp file on fsync failure; add unit tests for symlink refusal on both shim and JSON config targets and no temp leftovers. | Files: `src/installer.rs` | Verify: `cargo test installer::tests`
- [x] **T3**: Scope `antigravity` uninstall in `src/installer.rs:255-264` to ownership-scoped `harriet_hook_entry` commands (reuse `strip_harriet_entries`/`entry_is_harriet` on the `"harriet"` object and remove that key only when no user entries/keys remain) instead of `obj.remove("harriet")`; extend `installs_and_uninstalls_preserving_other_user_hooks` with an `antigravity` fixture containing unrelated keys and nested foreign hooks under `"harriet"`. | Files: `src/installer.rs` | Verify: `cargo test installer::tests::installs_and_uninstalls_preserving_other_user_hooks`
- [x] **T4**: In `tests/e2e.rs:12-33`, clear all inherited `HARRIET_*` and `XDG_*` variables in `run_harriet_with_env` before applying controlled env and `extra_env`; add symlink-target installer and corrupt-ledger-line regression cases (stderr diagnostic, clean stdout, surviving valid rows) to `e2e_install_uninstall_explain_and_log_filters_prune`. | Files: `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_install_uninstall_explain_and_log_filters_prune`
- [x] **T5**: Context sync: update `CONTEXT.md` (replace-don't-append, under 100 lines) and amend `docs/adr/0004-ledger-append-only.md` (single `write_all`, stderr diagnostics on corrupt lines, bounded `read_all_rows` aligned with `ledger_scan_max_rows` default while retaining tolerant crash recovery) and `docs/adr/0005-safe-installer.md` (symlink refusal via `symlink_metadata`, parent-dir fsync after rename, ownership-scoped `antigravity` uninstall) without creating redundant ADRs. | Files: `CONTEXT.md`, `docs/adr/0004-ledger-append-only.md`, `docs/adr/0005-safe-installer.md` | Verify: `flow context check`

## Execution Log

# Progress Log

## Goal
O4 + O5 + O6 (I6, I7, I8, I10) — Harden Harriet ledger writes and installer atomicity while preserving ADR-0004 crash tolerance and ADR-0005 hook preservation (/srv/data/Projects/github/gi4nks/harriet). `--bump skip`: no version bump/tag. Scope: `src/core/ledger.rs`, `src/installer.rs`, `tests/e2e.rs` only; no new dependencies; leave `make check` to flow complete. Micro-tasks (mark `- [x]` on disk after each Verify): - T1: Encode each `LedgerRecord` once and write with a single `write_all` in `append_row` (`src/core/ledger.rs:52-63`), emit a stderr diagnostic for skipped corrupt lines (`:73-77,119-125`) without failing closed, and align offline `read_all_rows` consumers with `ledger_scan_max_rows` (`:81-96`, `src/main.rs:282,335-337,503,550,569`). | Verify: `cargo test core::ledger` - T2: Detect symlinked shim and host config targets with `symlink_metadata` (`src/installer.rs:142-150,239-253`) and fsync parent dir after `fs::rename` (`:20-57`). | Verify: `cargo test installer::tests` - T3: Scope `antigravity` uninstall to ownership-scoped `harriet_hook_entry` commands instead of `obj.remove("harriet")` (`src/installer.rs:255-264`). | Verify: `cargo test installer::tests::installs_and_uninstalls_preserving_other_user_hooks` - T4: Clear inherited `HARRIET_*`/`XDG_*` variables in `run_harriet` (`tests/e2e.rs:12-33`) and add symlink-target and corrupt-ledger-line regression cases. | Verify: `cargo test --test e2e e2e_install_uninstall_explain_and_log_filters_prune` Full gate `make check` must pass. `flow complete --bump skip -y` archives spec, merges, pushes to `origin` and `github`, `make install` WITHOUT bump.

Next task: done

## T1 — In `src/core/ledger.rs`, encode each `LedgerRecord` once (including trailing newline) and issue a single `write_all` in `append_row` (`:52-63`); emit a stderr diagnostic for skipped non-blank corrupt lines in `read_rows` and `read_recent_rows` (`:73-77,119-125`) while keeping tolerant skipping; align offline `read_all_rows` consumers with the `ledger_scan_max_rows` default (5000 from `src/config/schema.rs:146`, used by eval/explain/log/status/stats at `src/main.rs:294,349,536,574,594`) by bounding `read_all_rows` via `read_recent_rows` inside `src/core/ledger.rs`; add unit tests for single-write append, corrupt-line tolerance, and the row cap. [2026-12-27 11:21:27]
- **Verify**: `cargo test core::ledger` passed (auto-verified by `flow`).

## T2 — In `src/installer.rs`, use `fs::symlink_metadata` to detect symlinked shim and host config targets before install/uninstall (`:142-150,239-253`) and refuse them with a clear error so dotfile-managed symlinks are never silently replaced or followed; fsync the parent directory after `fs::rename` in `write_atomic` (`:20-57`), cleaning up the temp file on fsync failure; add unit tests for symlink refusal on both shim and JSON config targets and no temp leftovers. [2026-12-27 11:22:32]
- **Verify**: `cargo test installer::tests` passed (auto-verified by `flow`).

## T3 — Scope `antigravity` uninstall in `src/installer.rs:255-264` to ownership-scoped `harriet_hook_entry` commands (reuse `strip_harriet_entries`/`entry_is_harriet` on the `"harriet"` object and remove that key only when no user entries/keys remain) instead of `obj.remove("harriet")`; extend `installs_and_uninstalls_preserving_other_user_hooks` with an `antigravity` fixture containing unrelated keys and nested foreign hooks under `"harriet"`. [2026-12-27 11:23:57]
- **Verify**: `cargo test installer::tests::installs_and_uninstalls_preserving_other_user_hooks` passed (auto-verified by `flow`).

## T4 — In `tests/e2e.rs:12-33`, clear all inherited `HARRIET_*` and `XDG_*` variables in `run_harriet_with_env` before applying controlled env and `extra_env`; add symlink-target installer and corrupt-ledger-line regression cases (stderr diagnostic, clean stdout, surviving valid rows) to `e2e_install_uninstall_explain_and_log_filters_prune`. [2026-12-27 11:25:05]
- **Verify**: `cargo test --test e2e e2e_install_uninstall_explain_and_log_filters_prune` passed (auto-verified by `flow`).

## T5 — Context sync: update `CONTEXT.md` (replace-don't-append, under 100 lines) and amend `docs/adr/0004-ledger-append-only.md` (single `write_all`, stderr diagnostics on corrupt lines, bounded `read_all_rows` aligned with `ledger_scan_max_rows` default while retaining tolerant crash recovery) and `docs/adr/0005-safe-installer.md` (symlink refusal via `symlink_metadata`, parent-dir fsync after rename, ownership-scoped `antigravity` uninstall) without creating redundant ADRs. [2026-12-27 11:25:59]
- **Verify**: `flow context check` passed (auto-verified by `flow`).
