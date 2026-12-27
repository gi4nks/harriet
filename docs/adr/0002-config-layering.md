# ADR 0002: Strict Config Layering — `deny_unknown_fields`, Explicit `extends: []`, `HARRIET_MODE` Override

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet configuration is layered (defaults → global user rules → project rules → `HARRIET_MODE` override) and parsed from YAML/JSON. Loose schema parsing lets typos silently create dead config: misspelled rule keys are ignored, producing silent misbehavior that is hard to diagnose in a security/policy tool. Additionally, implicit preset inheritance makes it unclear which rules are active.

## Decision

1. **Strict parsing**: the schema layer (`src/config/schema.rs`) uses `serde(deny_unknown_fields)` with a `PartialHarrietConfig` layering model. Unknown or misspelled keys are rejected with a clear error instead of being ignored.
2. **Explicit inheritance**: presets are composed via an explicit `extends: []` list; there is no implicit preset chaining. The effective configuration is always traceable to the files and presets named by the user. Preset rules (`safety`, `verification`, `spec-driven`, `clarify`, `artifacts` from `src/config/presets.rs`) come solely from `extends`.
3. **Mode override, not mode presets**: `HARRIET_MODE` accepts only `enforce` and `observe` (trimmed, case-insensitive; `enforce` equals no override), re-applied at highest precedence after the first existing global config (e.g., `~/.harriet/rules.yaml`) and first existing project config. Unknown values are rejected with a stderr diagnostic (`Unknown HARRIET_MODE \`...\` (valid: enforce, observe)`); there are no mode-specific preset bundles. `HARRIET_MODE=observe` downgrades every decision to `pass` while still recording matched rules in the ledger. Shadowed config candidates are warned on stderr and reported by `harriet doctor` via `LoadedConfig.warnings`. CLI config resolution is fail-closed (errors exit non-zero), while hook stdout stays fail-open (`{}` exit `0` with stderr diagnostics) per ADR-0010; diagnostics are stderr-only and controlled by `HARRIET_LOG_LEVEL`.

## Consequences

- Config errors surface immediately at load time rather than as silent policy gaps.
- Behavior is reproducible across machines: the same `extends` graph, config files, and mode produce the same rules.
- Adding new config fields requires schema updates and is a deliberate, versioned change.
- Slightly more verbose user configs, offset by `harriet doctor` and `harriet rules` diagnostics that report the resolved layering and shadowed candidates; hook stdout is never polluted by diagnostics.
