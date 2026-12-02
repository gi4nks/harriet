# Changelog

All notable changes to Harriet are documented here. This project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] (2026-12-02)

### Added
- **Safe hook installer/uninstaller (`src/installer.rs`)**: `harriet install --host <claude-code|codex|antigravity> [--target <path>]` and `harriet uninstall` idempotently merge/remove Harriet hooks while preserving unrelated user hooks.
- **End-to-end `gate_rewrite`**: `rewrite_pattern` and `rewrite_replace` in `then` (validated by `harriet lint`), emitted as `updatedInput: { command }` on Claude Code/Codex/Antigravity and `rewrittenArgs` in canonical `harriet eval` JSON.
- **Declarative rule testing (`src/core/rule_test.rs`)**: `harriet test [file]` (default `.harriet-tests.yaml`) asserting `band`, `decision`, `matched_rule`, and `rewritten_args`.
- **Ledger filtering & retention**: `harriet log [n] [--session <id>] [--host <host>] [--band <band>] [--json] [--prune <days>]`.
- **File-level `Edit`/`Write` path protection**: `path_glob` condition with full `**` glob matching.
- **Explainability**: `harriet explain <rule-id>` and `harriet eval --explain`.
- **Architectural upgrades**: strict `#[serde(deny_unknown_fields)]` schema validation, `git diff --numstat` + TTL facts cache (`factsCacheTtlMs`), `maxContinuations` & `nudgeBudgetBytes` enforcement, and `SessionStart`/`PostCompact` open-state restoration.

### Fixed
- **Config layering (`src/config/schema.rs`)**: `PartialHarrietConfig` preserves inherited global fields when omitted in project config and allows explicit `extends: []` to clear default presets.
- **SemVer tooling (`Makefile`, `scripts/bump-version.py`)**: added `version`, `check`, `bump-*`, and `release-dry-run` targets, and fixed `CHANGELOG.md` insertion under `## [Unreleased]`.

## [0.1.0] (2026-12-02)

### Changed
- **Pure-Rust rewrite**: replaced the Node.js/TypeScript runtime with a single zero-C Rust binary (`Cargo.toml`) for ~2–4 ms hook startup latency.
- **Configuration & Presets (`src/config/`)**: YAML/JSON schema layering across global (`HARRIET_CONFIG`, XDG, `~/.harriet/rules.yaml`) and project (`.harriet.yaml`/`.harriet.json`) configs with `safety`, `verification`, `spec-driven`, `clarify`, and `artifacts` presets.
- **Deterministic Core (`src/core/`)**: Git + ledger fact derivation, locale-aware triage, append-only JSONL ledger, rule linting, `HARRIET_MODE=observe`, and unbypassable `loop-break` (`allow_bypass_permissions: false`).
- **Adapters & CLI (`src/adapters/`, `src/main.rs`)**: stdin/stdout hook support for `codex`, `claude-code`, `antigravity`, `opencode`, and `pi`, canonical `harriet eval` output for `lens`, plus `init`, `on`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`, and `version`.
- **CI/CD & Tooling**: added `Makefile` + `scripts/bump-version.py` SemVer automation, `.github/workflows/{ci,release}.yml`, `.gitea/workflows/ci.yml`, and full E2E binary integration tests (`tests/e2e.rs`).
