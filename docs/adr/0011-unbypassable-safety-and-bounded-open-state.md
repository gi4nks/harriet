# ADR 0011: Unbypassable Safety Gates and Bounded, Audited Open-State Restoration

Status: Accepted
Date: 2026-12-24

## Context

ADR 0003 established that `loop-break` sets `allow_bypass_permissions: false` and must never be suppressed by `permission_mode: bypassPermissions`. However, the rest of the `safety` preset left `allow_bypass_permissions` unset (`None`), so when a host enabled `bypassPermissions`, `evaluate_rules` in `src/core/policy.rs` skipped every safety rule whose `allow_bypass_permissions != Some(false)`. Destructive shell commands (`rm -rf`, `docker compose down -v`), `.env` reads via Bash or Read, destructive git commands (`reset --hard`, `clean -fd`, `checkout --`), and force pushes were therefore silently unguarded precisely in the permission mode where guardrails matter most. The invariant had been enforced for `loop-break` only, not for the underlying safety gates.

Separately, `SessionStart`/`PostCompact` open-state restoration in `src/runtime/host_runtime.rs` injected context built from the ledger without applying `limits.nudge_budget_bytes`, without respecting `HarrietMode::Observe`, and without recording an audit row. That allowed unbounded context injection (and potential recursive growth from restoration itself), violated observe mode's no-action guarantee, and left session-state injection invisible in the ledger.

## Decision

1. **All `safety` preset rules are unbypassable**: `deny-destructive-shell`, `deny-env-read`, `deny-env-read-tool`, `deny-git-destructive`, `deny-force-push`, and `dependency-review` set `allow_bypass_permissions: Some(false)` in `src/config/presets.rs`. The existing `evaluate_rules` check (`bypass_permissions && rule.allow_bypass_permissions != Some(false)`) now uniformly protects both safety gates and `loop-break` under `bypassPermissions`.
2. **Regression coverage for the invariant**: a unit assertion in `src/config/presets.rs` checks every safety rule sets `Some(false)`, and the E2E test `e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass` in `tests/e2e.rs` asserts both `deny-destructive-shell` and `loop-break` still deny with bypass enabled.
3. **Bounded restoration**: in the `SessionStart`/`PostCompact` branch of `process_event`, when `limits.nudge_budget_bytes > 0`, `compile_open_state` output is truncated to at most that many bytes on a UTF-8 character boundary (walking `is_char_boundary` backwards), matching policy nudge budgeting. A zero budget skips compilation and injection entirely.
4. **Observe-aware restoration**: if `loaded.config.mode == HarrietMode::Observe`, the branch returns `Band::Pass` with no actions and `observed_only: true` before compiling or writing anything.
5. **Auditable restoration**: whenever non-empty open state is injected, `append_row` records a ledger row with `rule_id: Some("open-state-restore")`, `band: "pass"`, `action: "inject_context"`, and `bytes_injected` equal to the injected byte count. Using `band: "pass"` avoids recursive `compile_open_state` accumulation from the injection record itself; all other ledger fields mirror the normalized event.
6. **Regression coverage for restoration**: `e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state` asserts observe mode emits no injection, that budget/UTF-8 truncation bounds injected bytes on a character boundary, and that the `open-state-restore` ledger row is present with the expected byte count.

## Consequences

- `permission_mode: bypassPermissions` no longer disables the `safety` preset; destructive shell, secrets reads, destructive git, and force pushes are denied in every permission mode, alongside `loop-break` (ADR 0003, ADR 0008).
- `harriet lint` continues to require `loop-break`'s `allow_bypass_permissions: false`; the preset unit test now extends that guarantee to all safety rules.
- Open-state injection is capped by `nudge_budget_bytes` and never splits a multi-byte UTF-8 character, so restoration cannot exceed the nudge budget or corrupt context.
- Observe mode stays read-only on restoration events, and every injection is attributable and measurable in the append-only JSONL ledger (ADR 0004) without feeding back into future restores.
- No LLM or network calls are introduced; the fail-open hook protocol of ADR 0003 and deterministic core of ADR 0001 are unchanged.

## Scope / Files
- `src/config/presets.rs` — `allow_bypass_permissions: Some(false)` on all `safety` rules; unit assertion covering them.
- `src/runtime/host_runtime.rs` — observe short-circuit, UTF-8-safe `nudge_budget_bytes` truncation, and `open-state-restore` ledger row.
- `tests/e2e.rs` — bypass safety/loop-break assertions and observe/budget/ledger restoration assertions.
- `CONTEXT.md` — ADR index entry.
