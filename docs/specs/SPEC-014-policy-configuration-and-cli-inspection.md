# SPEC-014: Policy Configuration and CLI Inspection

- **ID**: SPEC-014
- **Cluster**: Config / CLI
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/config/{yaml,presets,paths,schema,rules}.ts`, `src/core/rule-source.ts`, and `src/cli/harriet.ts`

## 1. Purpose

Provide zero-dependency declarative YAML/JSON configuration, composable presets,
XDG-aware path discovery, strict linting, and inspection commands shared across
every host adapter.

## 2. Scope

- **In scope**: block+flow YAML and JSON parsing, preset expansion, global/project
  layering, rule enabling/disabling/patching, XDG and `HARRIET_*` paths, and CLI
  inspection (`rules`, `lint`, `log`, `status`, `stats`).
- **Out of scope**: host-specific serialization (SPEC-013, SPEC-017, SPEC-019).
- **Entry points**: `parseYaml`, `resolveHarrietConfig`, `loadHarrietConfig`, `loadRuleConfig`,
  `resolveRuleSource`, `resolveRuleLayers`, `runCli`.

## 3. Data Model

- `HarrietConfig` (`version: 1`, `mode`, `extends`, `paths`, `detection`, `limits`,
  `storage`, `rules`) in `src/config/schema.ts`.
- Default presets: `["safety", "verification"]`. Opt-in presets: `spec-driven`, `clarify`, `artifacts`.

## 4. Flows

1. Global config discovery checks `$HARRIET_CONFIG`, `$HARRIET_CONFIG_DIR`/`$HARRIET_HOME`,
   `$XDG_CONFIG_HOME/harriet`, `~/.config/harriet` (`config.yaml|yml|json|rules.yaml`), and
   falls back to legacy `~/.harriet/rules.yaml` (`src/config/paths.ts`).
2. Project config discovery checks `.harriet.yaml`, `.harriet.yml`, `.harriet.json`, and
   `rules.yaml` in `cwd` (`src/config/paths.ts`).
3. Legacy top-level rule lists with `# extends: defaults` anywhere in leading comments
   overlay default presets rather than requiring the directive on line 1 (`src/config/yaml.ts`).
4. `{ id, enabled: false }` disables a rule; `{ id, enabled: true }` restores a preset
   rule from the built-in catalog without repeating `when`/`then`; `{ id, allowBypassPermissions }`
   patches bypass behavior on an existing rule (`src/config/schema.ts`).
5. `harriet lint` validates syntax, schema keys, regex patterns, and non-commutative pairs.
6. `harriet rules`, `harriet log`, `harriet status`, and `harriet stats` inspect active
   configuration and ledger records (`src/cli/harriet.ts`).

## 5. Invariants & Business Rules

- Zero external runtime dependencies in `src/`.
- Unknown config, `when`, or `then` keys and invalid regexes fail strict validation in `lintRules` / `parseConfigLayer`.
- Invalid `on` policy config fails open on stdout (`{}` exit `0`) while writing diagnostics to `stderr`.

## 6. Operator Surface

CLI commands: `harriet rules [--json]`, `harriet lint [path]`, `harriet log [--limit N] [--session ID] [--json]`,
`harriet status`, `harriet stats [--json]`.

## 7. Acceptance Criteria (Given/When/Then)

- **G1**: Given a global file with a filename comment on line 1 and `# extends: defaults` on line 2,
  when parsed and resolved, then built-in default rules remain active alongside custom overrides.
- **G2**: Given block-style YAML or `.harriet.json`, when loaded, then `paths`, `detection`, `limits`,
  `storage`, and `rules` are parsed and validated identically.
- **G3**: Given a globally disabled preset rule and a project rule `{ id, enabled: true }`,
  when layers merge, then the preset rule is restored cleanly without repeating `when`/`then`.
- **G4**: Given an unknown `when` key or invalid `arg_match` regex, when `harriet lint` runs,
  then exit code is `1` and issues list the exact offending key or pattern.
- **G5**: Given XDG or `HARRIET_*` environment variables, when paths resolve, then configured
  directories take precedence over `~/.config/harriet` and legacy `~/.harriet/rules.yaml`.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Zero-dep YAML/JSON parser | `src/config/yaml.ts` |
| Presets & catalog | `src/config/presets.ts` |
| XDG & env path resolution | `src/config/paths.ts` |
| Schema validation & layering | `src/config/schema.ts`, `src/config/rules.ts`, `src/core/rule-source.ts` |
| CLI commands | `src/cli/harriet.ts` |
| Tests | `src/config/*.test.ts`, `src/core/rule-source.test.ts`, `src/cli/harriet.test.ts` |

## 9. Open Questions / Discrepancies

- None.

## 10. Related

- SPEC-015 host policy pipeline, SPEC-016 ledger/cache, SPEC-019 CLI DX.
