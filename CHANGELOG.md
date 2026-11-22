# Changelog

All notable changes to Harriet are documented here. This project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Claude Code adapter (`src/adapters/claude-code.ts`)** and **native Antigravity adapter (`src/adapters/antigravity.ts`)**, plus ready-to-use hook examples under `docs/examples/`.
- **Canonical `HostRuntime` (`src/runtime/host-runtime.ts`)** unifying stateful verification, loop breaking, fact caching, and JSONL ledger tracking across hosts, including `createOpenCodePlugin` and `createPiExtension` factories.
- **Declarative YAML/JSON configuration (`harriet.yaml` / `.harriet.json`)** with a zero-dependency block+flow YAML parser (`src/config/yaml.ts`), strict schema validation, and composable presets (`safety`, `verification`, and opt-in `spec-driven`, `clarify`, `artifacts`).
- **XDG-aware configuration, state, and user-scoped cache paths** (`src/config/paths.ts`) with `HARRIET_CONFIG`, `HARRIET_HOME`, `HARRIET_STATE_DIR`, and `HARRIET_CACHE_DIR` overrides.
- **Configurable project detection & limits**: configurable `paths.{source,tests,specs,changelog}`, `detection.{locales,substantiveDiffLines,testCommands}`, `limits`, and per-rule `allowBypassPermissions`.
- **Developer CLI DX commands**: `harriet init`, `harriet eval`, `harriet doctor`, `harriet stats`, `--help`, `--version`, `--json` output, and `--host` selection on `harriet on`.
- **GitHub SemVer release workflow** (`.github/workflows/release.yml`): supports a manual `auto`, `bootstrap`, or `release` run from GitHub Actions; `auto` bootstraps when no SemVer baseline exists and selects the next release afterward. It runs quality/build checks and publishes the release commit, tag, tarball, and SHA-256 asset. npm publishing remains manual.
- **Open-source community files**: `CONTRIBUTING.md`, `SECURITY.md`, GitHub issue/PR templates, and `npm pack --dry-run` verification in CI.

### Changed
- **Focused Harriet on Host Policy Guardrails** (split out the experimental embedded goal engine onto branch `backup/embedded-engine-wip` and removed private lab hosts/references).
- **Neutralized default policy**: `safety` + `verification` presets are active by default; spec-driven, deictic clarification, HTML artifact nudges, and Italian NLP patterns (`locales: ["it"]`) are now opt-in.
- Standardized injected rule tags on `[harriet:<ruleId>]` and Pi custom message type on `harriet`; renamed `deny-secrets` to `deny-destructive-shell` with expanded destructive command patterns.

### Fixed
- **`# extends: defaults` header bug**: recognized anywhere in leading comments instead of failing silently when preceded by another comment line.
- **`bypassPermissions` handling**: evaluated before category winner selection and respected per rule (`allow_bypass_permissions: false` keeps `loop-break` active).
- **Facts cache staleness**: added `factsCacheTtlMs` expiration, ledger byte-size mismatch checks, and explicit cache invalidation on `post_tool` / `post_bash` / `post_edit`.
- **Codex multi-nudge delivery & CLI diagnostics**: merged multiple allowed nudges in a single `additionalContext` response and surfaced invalid config/JSON diagnostics on `stderr` while keeping fail-open `{}` on `stdout`.
- **Pi & OpenCode adapter parity**: fixed Pi session deduplication across `input` and `before_agent_start`, forwarded tool failure/edit counts to `tool_call`, passed `event: "stop"` on `agent_settled`, and removed redundant prompt `collect` calls from OpenCode `tool.execute.before`.
- **Strict policy linting & timer cleanup**: flagged unknown `when`/`then` keys and invalid regexes in `harriet lint`, and cleared `setTimeout` timers cleanly in `runStage2Budgeted`.
- Reset `sameFailureCount` (`loop-break`) when a successful `tool_result` or passing `test_run` occurs after earlier failures.
