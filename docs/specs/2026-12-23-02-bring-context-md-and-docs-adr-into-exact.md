# Spec: Bring `CONTEXT.md` and `docs/adr/` into exact sync with the current codebase: refresh CONTEXT.md (replace-don't-append, <100 lines, <2000 tokens) so it reflects the current architecture, modules/entry points, shared helpers, invariants, and a complete ADR index; audit every ADR, fix outdated details, and add missing ADRs for major implemented decisions (next sequential numbers). No application code, tests, or build/config files are touched.

- **Date**: 2026-12-23 21:14:19 +0000
- **Branch**: flow/synchronize-the-repository-conte-20261223
- **Status**: Completed (4/4 tasks)

## Goal

Bring `CONTEXT.md` and `docs/adr/` into exact sync with the current codebase: refresh CONTEXT.md (replace-don't-append, <100 lines, <2000 tokens) so it reflects the current architecture, modules/entry points, shared helpers, invariants, and a complete ADR index; audit every ADR, fix outdated details, and add missing ADRs for major implemented decisions (next sequential numbers). No application code, tests, or build/config files are touched.

## Non-Negotiable Constraints

- Docs-only changes: never modify `src/`, `tests/`, `Cargo.toml`, `Makefile`, `.harriet.yaml`, CI files, or any other application/config code. Verify with `git status --short` that only `CONTEXT.md` and `docs/adr/*` change.
- Use surgical `edit`-style replacements in existing files; never append duplicate sections to `CONTEXT.md` (replace-don't-append).
- CONTEXT.md must stay under 100 lines and under 2000 tokens; ADRs use the standard sections (Status, Date, Context, Decision, Consequences, Scope/Files) and are written in English.
- New ADRs document only decisions already implemented in the code (cite real paths/functions); do not invent decisions or mark anything superseded unless a real successor exists.
- Reuse existing helpers/terminology from CONTEXT.md; keep ADR index entries consistent with actual filenames.
- Per-task `Verify:` commands are fast and targeted (`flow context check` + `git status --short`); leave full lint/build/full test suite to `flow complete`.

## Tasks

- [x] **T1**: Update ADR-0004 (`docs/adr/0004-ledger-append-only.md`) to match the actual ledger implementation: daily-sharded JSONL files (`ledger_file_path` → `day-<YYYYMMDD>.jsonl`), `prune_ledger(base_dir, keep_days)` removing whole day files by day number, `read_all_rows` aggregating all `.jsonl` files, and the `signature`/`bytes_injected` record fields; keep standard sections and Accepted status. | Files: `docs/adr/0004-ledger-append-only.md` | Verify: `flow context check && git status --short`
- [x] **T2**: Create ADR-0008 documenting deterministic prompt triage and graduated response bands: `triage_prompt`/`TurnFacts` facts (token count, EN/IT deictic detection, intent classification, completion claims), `Band::Pass/Nudge/Block` graduated enforcement in `evaluate_rules`, and open-state restoration via `compile_open_state` on `SessionStart`/`PostCompact` in `src/runtime/host_runtime.rs`; standard sections, Status Accepted, Scope/Files citing `src/core/triage.rs`, `src/core/policy.rs`, `src/runtime/host_runtime.rs`, `src/core/ledger.rs`. | Files: `docs/adr/0008-deterministic-triage-graduated-bands.md` | Verify: `flow context check && git status --short`
- [x] **T3**: Create ADR-0009 documenting bounded, deduplicated nudges: per-fact `nudge_facts_signature` dedup (default) with `dedupe_scope: session` legacy and `none` opt-outs, `nudge_budget_bytes` UTF-8-safe message truncation, `max_continuations` stop-veto cap, and `bytes_injected`/`signature` ledger recording; standard sections, Status Accepted, Scope/Files citing `src/core/policy.rs`, `src/core/ledger.rs`, `src/config/schema.rs`. | Files: `docs/adr/0009-bounded-deduplicated-nudges.md` | Verify: `flow context check && git status --short`
- [x] **T4**: Rewrite `CONTEXT.md` via replace-don't-append so it stays <100 lines / <2000 tokens and reflects the audited state: add ADR-0008 and ADR-0009 to the ADR index, mention daily-sharded ledger files in the `src/core/ledger.rs` bullet, and confirm every architecture bullet, shared-helper entry, and invariant matches the code (CLI list, adapters, presets, `serialize_canonical` for `harriet eval`); no other sections change. | Files: `CONTEXT.md` | Verify: `flow context check && wc -l CONTEXT.md && git status --short`

## Execution Log

# Progress Log

## Goal
Synchronize the repository context layer strictly from the current codebase (do NOT modify application code, tests, or build/config files): 1. Inspect the repository layout, manifests, README, existing CONTEXT.md, and all files under docs/adr/. 2. Update CONTEXT.md using replace-don't-append so it stays concise (<100 lines, <2000 tokens) and accurately reflects: current architecture, key modules/entry points, shared helpers (reuse first), domain/safety invariants, and an index of all active ADRs. 3. Audit every ADR in docs/adr/: - Create missing ADRs for major real architectural decisions already implemented in the codebase (using the next sequential number and standard sections: Status, Date, Context, Decision, Consequences, Scope/Files). - Update outdated ADRs so paths, APIs, and details match the actual code. - Mark superseded ADRs clearly as 'Superseded by ADR-XXXX' (or remove empty/placeholder ADRs that do not represent real decisions). 4. Run 'flow context check' (and verify no application code was touched with git status) until all context budgets and checks pass.

Next task: done

## T1 — Update ADR-0004 (`docs/adr/0004-ledger-append-only.md`) to match the actual ledger implementation: daily-sharded JSONL files (`ledger_file_path` → `day-<YYYYMMDD>.jsonl`), `prune_ledger(base_dir, keep_days)` removing whole day files by day number, `read_all_rows` aggregating all `.jsonl` files, and the `signature`/`bytes_injected` record fields; keep standard sections and Accepted status. [2026-12-23 21:05:41]
- **Verify**: `flow context check && git status --short` passed (auto-verified by `flow`).

## T2 — Create ADR-0008 documenting deterministic prompt triage and graduated response bands: `triage_prompt`/`TurnFacts` facts (token count, EN/IT deictic detection, intent classification, completion claims), `Band::Pass/Nudge/Block` graduated enforcement in `evaluate_rules`, and open-state restoration via `compile_open_state` on `SessionStart`/`PostCompact` in `src/runtime/host_runtime.rs`; standard sections, Status Accepted, Scope/Files citing `src/core/triage.rs`, `src/core/policy.rs`, `src/runtime/host_runtime.rs`, `src/core/ledger.rs`. [2026-12-23 21:08:34]
- **Verify**: `flow context check && git status --short` passed (auto-verified by `flow`).

## T3 — Create ADR-0009 documenting bounded, deduplicated nudges: per-fact `nudge_facts_signature` dedup (default) with `dedupe_scope: session` legacy and `none` opt-outs, `nudge_budget_bytes` UTF-8-safe message truncation, `max_continuations` stop-veto cap, and `bytes_injected`/`signature` ledger recording; standard sections, Status Accepted, Scope/Files citing `src/core/policy.rs`, `src/core/ledger.rs`, `src/config/schema.rs`. [2026-12-23 21:10:33]
- **Verify**: `flow context check && git status --short` passed (auto-verified by `flow`).

## T4 — Rewrite `CONTEXT.md` via replace-don't-append so it stays <100 lines / <2000 tokens and reflects the audited state: add ADR-0008 and ADR-0009 to the ADR index, mention daily-sharded ledger files in the `src/core/ledger.rs` bullet, and confirm every architecture bullet, shared-helper entry, and invariant matches the code (CLI list, adapters, presets, `serialize_canonical` for `harriet eval`); no other sections change. [2026-12-23 21:14:18]
- **Verify**: `flow context check && wc -l CONTEXT.md && git status --short` passed (auto-verified by `flow`).
