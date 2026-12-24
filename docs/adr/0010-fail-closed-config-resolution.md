# ADR 0010: Fail-Closed Config Resolution with Fail-Open Hook Output

Status: Accepted
Date: 2026-12-24

## Context

ADR 0002 introduced strict `deny_unknown_fields` parsing and explicit `extends: []` preset composition, but preset resolution itself had a silent failure mode: `preset_rules` returned an error for an unknown preset name, and that error was downgraded to a warning while resolution continued with an empty rule set. A typo such as `preset: safety` in `.harriet.yaml` (or `extends: [not-a-preset]`) therefore produced a configuration that looked healthy to `harriet doctor` while enforcing zero rules — the worst outcome for a security/policy guardrail, because silent non-enforcement is indistinguishable from a passing check.

At the same time, ADR 0003 requires `harriet on` to fail open on stdout (`{}`, exit `0`) with diagnostics on stderr so a host agent loop is never blocked by a Harriet error. Config resolution errors must be visible without violating that hook protocol.

## Decision

1. **Fail closed during config resolution**: `load_effective_config` in `src/config/schema.rs` propagates `resolve_preset_rules(&cfg.extends)?` as `Err(e)` instead of pushing a warning and continuing with empty rules. Unknown preset names return a descriptive error listing the valid presets (from `src/config/presets.rs`).
2. **Bare preset names in `extends`**: `.harriet.yaml` lists built-in presets by bare name (`safety`, `verification`, `spec-driven`), not `preset:`-prefixed strings, so the resolved rule set actually includes `deny-destructive-shell` and `loop-break`.
3. **Fail open only at the hook boundary**: `harriet on` routes the config error through the existing `process_event` error path, which writes the diagnostic (including `Unknown preset ...` and `failing open`) to stderr and emits `{}` with exit `0` on stdout (ADR 0003). The `loop-break` invariant remains intact whenever config resolves successfully.
4. **Visible failures for CLI inspection**: `doctor`, `lint`, `rules`, and `status` exit non-zero on config resolution errors, so users and CI detect misconfiguration immediately.
5. **Regression coverage**: E2E tests in `tests/e2e.rs` assert that `harriet doctor` run from the repository root reports active rules including `deny-destructive-shell` and `loop-break`, and that an unknown `extends` entry fails the inspection commands while `on` still fails open with the diagnostic on stderr.

## Consequences

- Silent fail-empty preset resolution is eliminated: any invalid `extends` entry is an explicit config error listing valid presets.
- The strictness/composition guarantees of ADR 0002 now extend to preset name resolution, not just field names.
- The fail-open hook protocol of ADR 0003 is preserved; errors are surfaced on stderr while stdout stays parseable `{}`.
- Users with legacy `preset:`-prefixed `extends` entries must migrate to bare preset names; they will otherwise get a clear diagnostic rather than silent non-enforcement.
- `loop-break` and other safety rules are active by default in this repository's `.harriet.yaml`.

## Scope / Files
- `src/config/schema.rs` — `load_effective_config` propagates preset resolution errors with `?`.
- `src/config/presets.rs` — `preset_rules` / `resolve_preset_rules` error messages listing valid presets (unchanged contract).
- `.harriet.yaml` — bare preset names in `extends`.
- `tests/e2e.rs` — regression tests for active repository rules and unknown-preset fail-closed/fail-open behavior.
- `CONTEXT.md` — ADR index entry.
