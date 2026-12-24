# Spec: Fix silent fail-empty preset resolution in Harriet so unknown preset names produce visible config errors while `harriet on` keeps its fail-open stdout (`{}` exit 0, diagnostic on stderr). Repair `.harriet.yaml` to use bare preset names so this repository loads its active safety/verification/spec-driven rules, add regression E2E coverage, and document the resolution policy in ADR-0010 and CONTEXT.md.

- **Date**: 2026-12-24 15:49:53 +0000
- **Branch**: flow/fix-silent-fail-empty-preset-res-20261224
- **Status**: Completed (3/3 tasks)

## Goal

Fix silent fail-empty preset resolution in Harriet so unknown preset names produce visible config errors while `harriet on` keeps its fail-open stdout (`{}` exit 0, diagnostic on stderr). Repair `.harriet.yaml` to use bare preset names so this repository loads its active safety/verification/spec-driven rules, add regression E2E coverage, and document the resolution policy in ADR-0010 and CONTEXT.md.

## Non-Negotiable Constraints

- Scope limited to `src/config/schema.rs`, `.harriet.yaml`, `tests/e2e.rs`, `docs/adr/`, `CONTEXT.md`, and `PLAN.md`; do not touch `src/installer.rs`, `src/core/policy.rs`, or `PROGRESS.md`.
- Preserve all Harriet domain invariants: no LLM/network calls; tests never touch real user config/ledger/hooks (use temp dirs); `harriet on` always fails open on stdout (`{}`, exit 0) with diagnostics on stderr; `loop-break` keeps `allow_bypass_permissions: false`.
- Keep strict config layering (ADR-0002: `deny_unknown_fields`, explicit `extends: []`, `HARRIET_MODE`) and fail-open hook protocol (ADR-0003); leave global lint/format/full-suite checks (`make check`) to `flow complete`.
- Prefer surgical `edit` changes; write documentation and ADRs in English and keep `CONTEXT.md` under 100 lines.
- `load_effective_config` returns `Err(e)` for unknown preset names rather than pushing a warning and silently yielding empty rules; `doctor`, `lint`, `rules`, and `status` exit non-zero on that error through their existing error paths.

## Tasks

- [x] **T1**: Replace `preset:` prefixes in `.harriet.yaml` `extends` with bare preset names (`safety`, `verification`, `spec-driven`) and add a regression E2E test in `tests/e2e.rs` asserting `harriet doctor` run from this repository root reports `>0` active rules including `deny-destructive-shell` and `loop-break` | Files: `.harriet.yaml`, `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_init_doctor_rules_lint_and_version`
- [x] **T2**: In `load_effective_config` (`src/config/schema.rs`), return `Err(e)` on unknown preset names instead of pushing a warning and returning empty rules; keep `harriet on` stdout `{}` exit 0 with the diagnostic on stderr via the existing `process_event` error path while `doctor`, `lint`, `rules`, and `status` exit non-zero; add an E2E test in `tests/e2e.rs` covering both behaviors | Files: `src/config/schema.rs`, `tests/e2e.rs` | Verify: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state`
- [x] **T3**: Record ADR-0010 (English, standard sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting fail-closed config resolution with fail-open hook output, and add it to the `CONTEXT.md` ADR index keeping `CONTEXT.md` under 100 lines | Files: `docs/adr/0010-fail-closed-config-resolution.md`, `CONTEXT.md` | Verify: `flow context check`

## Execution Log

# Progress Log

## Goal
Fix silent fail-empty preset resolution in Harriet and make config errors visible while preserving fail-open hook stdout (C1, C7, ADR-0002/0003). Scope: src/config/schema.rs, .harriet.yaml, tests/e2e.rs, docs/adr/, CONTEXT.md only; do not touch installer.rs, policy.rs, or PROGRESS.md. - [ ] **T1**: Replace the preset: prefixes in .harriet.yaml extends with bare preset names (safety, verification, spec-driven) and add a regression E2E test in tests/e2e.rs asserting that harriet doctor reports >0 active rules including deny-destructive-shell and loop-break when run from this repository root. | Files: .harriet.yaml, tests/e2e.rs | Verify: `cargo test --test e2e e2e_init_doctor_rules_lint_and_version` - [ ] **T2**: In load_effective_config (src/config/schema.rs), return Err(e) on unknown preset names instead of pushing a warning and returning empty rules; harriet on must keep stdout {} exit 0 with the diagnostic on stderr via the existing process_event error path, while doctor, lint, rules, and status must exit non-zero. Add an E2E test covering both behaviors. | Files: src/config/schema.rs, tests/e2e.rs | Verify: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` - [ ] **T3**: Record ADR-0010 (English, standard sections) documenting fail-closed config resolution with fail-open hook output, and add it to the CONTEXT.md ADR index keeping CONTEXT.md under 100 lines. | Files: docs/adr/0010-fail-closed-config-resolution.md, CONTEXT.md | Verify: `flow context check`

Next task: done

## T1 — Replace `preset:` prefixes in `.harriet.yaml` `extends` with bare preset names (`safety`, `verification`, `spec-driven`) and add a regression E2E test in `tests/e2e.rs` asserting `harriet doctor` run from this repository root reports `>0` active rules including `deny-destructive-shell` and `loop-break` [2026-12-24 15:48:17]
- **Verify**: `cargo test --test e2e e2e_init_doctor_rules_lint_and_version` passed (auto-verified by `flow`).

## T2 — In `load_effective_config` (`src/config/schema.rs`), return `Err(e)` on unknown preset names instead of pushing a warning and returning empty rules; keep `harriet on` stdout `{}` exit 0 with the diagnostic on stderr via the existing `process_event` error path while `doctor`, `lint`, `rules`, and `status` exit non-zero; add an E2E test in `tests/e2e.rs` covering both behaviors [2026-12-24 15:48:59]
- **Verify**: `cargo test --test e2e e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` passed (auto-verified by `flow`).

## T3 — Record ADR-0010 (English, standard sections: Status, Date, Context, Decision, Consequences, Scope / Files) documenting fail-closed config resolution with fail-open hook output, and add it to the `CONTEXT.md` ADR index keeping `CONTEXT.md` under 100 lines [2026-12-24 15:49:52]
- **Verify**: `flow context check` passed (auto-verified by `flow`).
