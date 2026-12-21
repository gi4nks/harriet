# ADR 0002: Strict Config Layering — `deny_unknown_fields`, Explicit `extends: []`, `HARRIET_MODE` Presets

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet configuration is layered (presets → user rules → mode-specific overrides) and parsed from YAML/JSON. Loose schema parsing lets typos silently create dead config: misspelled rule keys are ignored, producing silent misbehavior that is hard to diagnose in a security/policy tool. Additionally, implicit preset inheritance makes it unclear which rules are active.

## Decision

1. **Strict parsing**: the schema layer (`src/config/schema.rs`) uses `serde(deny_unknown_fields)` with a `PartialHarrietConfig` layering model. Unknown or misspelled keys are rejected with a clear error instead of being ignored.
2. **Explicit inheritance**: presets are composed via an explicit `extends: []` list; there is no implicit preset chaining. The effective configuration is always traceable to the files and presets named by the user.
3. **Mode presets**: `HARRIET_MODE` selects built-in presets (e.g., `safety`, `verification`, `spec-driven`, `clarify`, `artifacts`) from `src/config/presets.rs`, layered over the base user config in `~/.harriet/rules.yaml`.

## Consequences

- Config errors surface immediately at load time rather than as silent policy gaps.
- Behavior is reproducible across machines: the same `extends` graph and mode produce the same rules.
- Adding new config fields requires schema updates and is a deliberate, versioned change.
- Slightly more verbose user configs, offset by `harriet doctor` and `harriet rules` diagnostics that report the resolved layering.
