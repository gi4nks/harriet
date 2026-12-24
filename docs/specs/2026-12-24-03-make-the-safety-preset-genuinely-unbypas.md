# Spec: Make the `safety` preset genuinely unbypassable under `permission_mode: bypassPermissions` and bring `SessionStart`/`PostCompact` open-state restoration under the nudge byte budget, `HarrietMode::Observe`, and ledger audit (C3, C6, ADR-0003/0008/0009), documented in ADR-0011 with an updated `CONTEXT.md` ADR index.

- **Date**: 2026-12-24 16:01:00 +0000
- **Branch**: flow/enforce-safety-gates-under-bypas-20261224
- **Status**: Completed (3/3 tasks)

## Goal

Make the `safety` preset genuinely unbypassable under `permission_mode: bypassPermissions` and bring `SessionStart`/`PostCompact` open-state restoration under the nudge byte budget, `HarrietMode::Observe`, and ledger audit (C3, C6, ADR-0003/0008/0009), documented in ADR-0011 with an updated `CONTEXT.md` ADR index.

## Non-Negotiable Constraints

- Scope is strictly `src/config/presets.rs`, `src/runtime/host_runtime.rs`, `tests/e2e.rs`, `docs/adr/`, `CONTEXT.md`, and `PLAN.md`; do **not** edit `PROGRESS.md` or `src/installer.rs`.
- Use surgical `edit` changes consistent with existing Rust/pure-policy style; no LLM or network calls, no new dependencies.
- Preserve invariants: `harriet on` fails open on stdout (`{}`, exit `0`) with stderr diagnostics; `loop-break` sets `allow_bypass_permissions: false` and is never suppressed by `bypassPermissions`; never touch real user config/ledger/hooks in tests (temp dirs only).
- Open-state restoration must respect `limits.nudge_budget_bytes` with UTF-8 char-boundary-safe truncation, emit no injection when `loaded.config.mode == HarrietMode::Observe`, and record an auditable `open-state-restore` `inject_context` ledger row without recursively feeding restoration rows back into `compile_open_state` (which selects `block`/`nudge` rows).
- Write ADRs and `CONTEXT.md` in English; keep `CONTEXT.md` under 100 lines.
- Per-task `Verify:` commands are fast, targeted, and executable; leave global `make check` / full-suite / clippy / fmt checks to `flow complete`. No separate verification-only task.

## Tasks

- [x] **T1**: Set `allow_bypass_permissions: Some(false)` on every rule in the `safety` preset (`deny-destructive-shell`, `deny-env-read`, `deny-env-read-tool`, `deny-git-destructive`, `deny-force-push`, `dependency-review`) so destructive shell, `.env` read, destructive git, and force push still deny under `permission_mode: bypassPermissions`; extend `e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass` in `tests/e2e.rs` to assert both `deny-destructive-shell` and `loop-break` deny with bypass enabled, and add a preset unit assertion covering all safety rules. | Files: `src/config/presets.rs`, `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass && cargo test --lib config::presets`
- [x] **T2**: In the `SessionStart`/`PostCompact` branch of `process_event`, apply `limits.nudge_budget_bytes` with UTF-8-safe truncation to `open_state`, skip injection when `loaded.config.mode == HarrietMode::Observe` (returning a pass decision with `observed_only: true`), and append a ledger row (`rule_id: Some("open-state-restore")`, `action: "inject_context"`, `bytes_injected` set to injected bytes, `band: "pass"` to avoid recursive `compile_open_state` accumulation) so restoration is bounded and auditable; extend `e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` with observe-mode, budget/UTF-8 truncation, and ledger-row assertions. | Files: `src/runtime/host_runtime.rs`, `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state`
- [x] **T3**: Write `docs/adr/0011-unbypassable-safety-and-bounded-open-state.md` (English, standard ADR sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting unbypassable safety gates under `bypassPermissions` and bounded/UTF-8-safe, observe-aware, ledger-audited open-state restoration, and add its entry to the `CONTEXT.md` ADR index while staying under 100 lines. | Files: `docs/adr/0011-unbypassable-safety-and-bounded-open-state.md`, `CONTEXT.md` | Verify: `flow context check`

## Execution Log

# Progress Log

## Goal
Enforce safety gates under bypassPermissions and bring open-state restoration under nudge budget, observe mode, and ledger audit (C3, C6, ADR-0003/0008/0009). Scope: src/config/presets.rs, src/runtime/host_runtime.rs, tests/e2e.rs, docs/adr/, CONTEXT.md only; do not edit PROGRESS.md or installer.rs. - [ ] **T1**: Set allow_bypass_permissions: false on every rule in the safety preset so destructive shell, .env read, destructive git, and force push remain blocked under permission_mode: bypassPermissions; add an E2E test asserting both deny-destructive-shell and loop-break still deny with bypass enabled. | Files: src/config/presets.rs, tests/e2e.rs | Verify: `cargo test --test e2e e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass` - [ ] **T2**: In the SessionStart/PostCompact branch of process_event, apply limits.nudge_budget_bytes with UTF-8-safe truncation, skip injection when loaded.config.mode == HarrietMode::Observe, and append an open-state-restore inject_context row to the ledger so restoration is bounded and auditable. Add E2E assertions for observe mode and the ledger row. | Files: src/runtime/host_runtime.rs, tests/e2e.rs | Verify: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` - [ ] **T3**: Write ADR-0011 (English, standard sections) documenting unbypassable safety gates and bounded/audited open-state restoration, and update the CONTEXT.md ADR index under 100 lines. | Files: docs/adr/0011-unbypassable-safety-and-bounded-open-state.md, CONTEXT.md | Verify: `flow context check`

Next task: done

## T1 — Set `allow_bypass_permissions: Some(false)` on every rule in the `safety` preset (`deny-destructive-shell`, `deny-env-read`, `deny-env-read-tool`, `deny-git-destructive`, `deny-force-push`, `dependency-review`) so destructive shell, `.env` read, destructive git, and force push still deny under `permission_mode: bypassPermissions`; extend `e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass` in `tests/e2e.rs` to assert both `deny-destructive-shell` and `loop-break` deny with bypass enabled, and add a preset unit assertion covering all safety rules. [2026-12-24 15:58:47]
- **Verify**: `cargo test --test e2e e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass && cargo test --lib config::presets` passed (auto-verified by `flow`).

## T2 — In the `SessionStart`/`PostCompact` branch of `process_event`, apply `limits.nudge_budget_bytes` with UTF-8-safe truncation to `open_state`, skip injection when `loaded.config.mode == HarrietMode::Observe` (returning a pass decision with `observed_only: true`), and append a ledger row (`rule_id: Some("open-state-restore")`, `action: "inject_context"`, `bytes_injected` set to injected bytes, `band: "pass"` to avoid recursive `compile_open_state` accumulation) so restoration is bounded and auditable; extend `e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` with observe-mode, budget/UTF-8 truncation, and ledger-row assertions. [2026-12-24 16:00:31]
- **Verify**: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` passed (auto-verified by `flow`).

## T3 — Write `docs/adr/0011-unbypassable-safety-and-bounded-open-state.md` (English, standard ADR sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting unbypassable safety gates under `bypassPermissions` and bounded/UTF-8-safe, observe-aware, ledger-audited open-state restoration, and add its entry to the `CONTEXT.md` ADR index while staying under 100 lines. [2026-12-24 16:01:00]
- **Verify**: `flow context check` passed (auto-verified by `flow`).
