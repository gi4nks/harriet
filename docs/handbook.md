# Harriet Handbook

This handbook is the comprehensive guide for operators and contributors using Harriet. Behavior contracts and Given/When/Then criteria live under [`docs/specs/`](specs/SPEC-INDEX.md).

> **Trust boundary:** Harriet is a deterministic policy layer, not an operating-system, filesystem, or network sandbox. It only acts on events sent by a configured host integration, and the host applies the returned response. Keep OS permissions, containers, secret management, and manual code review enabled.

---

## 1. Architecture & Decision Flow

Harriet evaluates lifecycle events from coding agents (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, compaction) outside the language model.

```mermaid
flowchart LR
    Host[Host Event] --> Adapter[Thin Adapter]
    Adapter --> Runtime[Canonical HostRuntime]
    Config[YAML/JSON Config & Presets] --> Runtime
    Runtime --> Facts[Git + Ledger Facts + TTL Cache]
    Facts --> Triage[Locale-aware Triage]
    Triage --> Policy[Rule Evaluation + Bypass Gate]
    Policy --> Bounds[Session Dedupe & UTF-8 Budgets]
    Bounds --> Ledger[XDG JSONL Ledger]
    Bounds --> Adapter
    Adapter --> Host
```

| Module | Responsibility |
|---|---|
| `src/config/yaml.ts` | Zero-dependency block & flow YAML + native JSON parser; detects `# extends: defaults` anywhere in leading comments. |
| `src/config/presets.ts` | Composable built-in rule presets (`safety`, `verification`, `spec-driven`, `clarify`, `artifacts`). |
| `src/config/paths.ts` | XDG-aware global config, state ledger, and user-scoped ephemeral cache resolution with `HARRIET_*` overrides. |
| `src/config/schema.ts`, `src/config/rules.ts` | Declarative schema parsing, strict key/regex/type validation, and preset → global → project layering. |
| `src/core/facts.ts`, `src/core/facts-cache.ts` | Configurable path/glob Git inspection, ledger counters, and TTL + ledger-size validated facts caching. |
| `src/core/triage.ts` | Deterministic prompt classification (`PASS`, `NUDGE`, `REQUIRE`, `GATE`) with opt-in `locales`. |
| `src/core/policy.ts`, `src/core/lint.ts` | Condition matching, per-rule `allow_bypass_permissions`, deduplication, priority selection, and strict linting. |
| `src/core/test-commands.ts` | Extensible test-suite command recognition shared across runtime and adapters. |
| `src/core/ledger.ts` | Date-sharded append-only JSONL ledger, open-state compaction summaries, and daily statistics. |
| `src/runtime/host-runtime.ts` | Unified stateful execution pipeline shared by host adapters. |
| `src/adapters/*` | Host-specific event/response translation for Claude Code, Codex CLI, Antigravity, OpenCode, and Pi. |
| `src/cli/harriet.ts` | CLI entry point (`init`, `on`, `eval`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`). |

---

## 2. Configuration Schema & Presets

### Config discovery & precedence

1. **Presets:** Specified via `extends` (default: `["safety", "verification"]`).
2. **Global config** (first match wins):
   - `$HARRIET_CONFIG`
   - `$HARRIET_CONFIG_DIR/{config.yaml,config.yml,config.json,rules.yaml}` or `$HARRIET_HOME/...`
   - `$XDG_CONFIG_HOME/harriet/{config.yaml,config.yml,config.json,rules.yaml}`
   - `~/.config/harriet/{config.yaml,config.yml,config.json,rules.yaml}`
   - Legacy `~/.harriet/rules.yaml`
3. **Project config** (first match in active `cwd` wins):
   - `.harriet.yaml` → `.harriet.yml` → `.harriet.json` → `rules.yaml`

### Declarative YAML / JSON format

Both block YAML and flow YAML (as well as JSON) are supported natively:

```yaml
version: 1
mode: enforce                 # enforce | observe
extends:
  - preset:safety
  - preset:verification

paths:
  source: ["src/**", "packages/**/src/**"]
  tests: ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"]
  specs: ["docs/specs/**"]
  changelog: ["CHANGELOG.md"]

detection:
  locales: ["en"]             # opt-in ["en", "it"] for Italian prompt/completion heuristics
  substantiveDiffLines: 20
  testCommands:
    - "(?:^|[\\s;&|])(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test"

limits:
  clarifyDeicticTokens: 8
  sameFailureLimit: 3
  maxContinuations: 1
  nudgeBudgetBytes: 500
  openStateMaxChars: 2500
  gitTimeoutMs: 1000
  factsCacheTtlMs: 3000

rules:
  - id: tests-sync
    enabled: false            # disable a preset rule
  - id: deny-force-push
    allowBypassPermissions: false
```

### Restoring & patching preset rules

- A project rule `{ id: "tests-sync", enabled: true }` automatically restores that rule from the preset catalog even if disabled globally, without repeating `when`/`then`.
- A partial override `{ id: "deny-force-push", allowBypassPermissions: false }` updates only that property on the active rule.
- Legacy top-level rule arrays (`- id: ...`) continue to work: `# extends: defaults` is recognized on **any leading comment line**, even after file header comments.

---

## 3. Storage, Caching & Observe Mode

- **Ledger:** `$HARRIET_STATE_DIR` → `$HARRIET_HOME/ledger` → `$XDG_STATE_HOME/harriet/ledger` → `~/.local/state/harriet/ledger/YYYY-MM-DD.jsonl` (UTC date).
- **Facts cache:** `$HARRIET_CACHE_DIR` → `$XDG_CACHE_HOME/harriet` → `<tmpdir>/harriet-<uid>/facts.json`.
  - Cache entries include `version`, `cachedAt`, and `ledgerSize`.
  - Reads automatically expire after `limits.factsCacheTtlMs` (default `3000ms`) or whenever the ledger byte size changes.
  - `post_tool` / `post_bash` / `post_edit` events explicitly invalidate the session cache.
- **Observe-only mode:** Set `mode: observe` in config or `HARRIET_MODE=observe` in the environment. Harriet evaluates and logs all candidate actions to the ledger while suppressing enforcement at the host boundary.

---

## 4. Host Integrations

### Claude Code
Configure `.claude/settings.json` using [`docs/examples/claude-code-hooks.json`](examples/claude-code-hooks.json) (or run `harriet init --host claude-code`). Tool inputs normalize `file_path` → `path` and `cmd` → `command`.

### Codex CLI
Merge [`docs/examples/codex-hooks.json`](examples/codex-hooks.json) into `~/.codex/hooks.json`. Multiple allowed prompt nudges merge into a single `additionalContext` payload instead of dropping later nudges. `Stop` serializes context/vetoes via `{ decision: "block", reason }`, and post-compaction state is restored via `SessionStart(source=compact)`.

### Antigravity
Wire [`docs/examples/antigravity-hooks.json`](examples/antigravity-hooks.json) using `harriet on --host antigravity <Event>`. Runs in a single Node process, maps `run_command`/`view_file`/`write_to_file`/`replace_file_content` tools, and reads `PLANNER_RESPONSE` from `transcriptPath` on `Stop` when needed.

### OpenCode & Pi
Use the batteries-included `createOpenCodePlugin` (`harriet/adapters/opencode`) or `createPiExtension` (`harriet/adapters/pi`) backed by `HostRuntime` for automatic ledger tracking, loop breaking, and cache invalidation. The lower-level `createHarriet` and `registerPiExtension` factories remain supported for custom embedding.

---

## 5. CLI Reference & Troubleshooting

- `harriet init [--host ...] [--presets ...] [--format yaml|json] [--dir ...] [--force]`
- `harriet eval [--tool ... --cmd ... | --path ... | --arg <json> | --prompt ...] [--event prompt|stop] [--cwd ...] [--json]`
- `harriet doctor [--cwd ...] [--json]`
- `harriet rules [--cwd ...] [--json]`
- `harriet lint [path] [--cwd ...]`
- `harriet log [--limit N] [--session ID] [--json]` / `harriet status`
- `harriet stats [--json]`

**Troubleshooting:**
1. Run `harriet doctor` to confirm resolved config files, active presets, locales, and zero lint errors.
2. Test rules directly with `harriet eval --tool Bash --cmd "..."` or `harriet eval --prompt "..."`.
3. Inspect `harriet log` or `harriet stats` to verify host events are reaching Harriet and not running in `observe` mode.
4. Check if `harriet on` emitted any diagnostic warnings to `stderr` (Harriet fails open on stdout `{}` to avoid crashing hosts, while surfacing invalid config/JSON diagnostics on `stderr`).

---

## 6. Development & Specifications

```bash
npm ci
npm run typecheck
npm test
npm run test:coverage
make build
npm pack --dry-run
```

See [`docs/specs/SPEC-INDEX.md`](specs/SPEC-INDEX.md) for all feature contracts (`SPEC-013`…`SPEC-019`) and [`CONTRIBUTING.md`](../CONTRIBUTING.md) for contributor guidelines.

---

## 7. Semantic Versioning & Releases

Harriet uses stable `MAJOR.MINOR.PATCH` SemVer (`SPEC-018`), with `package.json` as the authoritative manifest and `package-lock.json` kept in lockstep. Annotated release tags use `vX.Y.Z`.

### Conventional Commits & release level mapping
- `feat` → `minor`
- `fix`, `perf`, `revert` → `patch`
- `<type>!:` or a `BREAKING CHANGE:` footer → `major`
- `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore` → no release bump

### Tooling & CI / Release workflows

| Script / Workflow | Purpose |
|---|---|
| `scripts/check-version.mjs` (`npm run version:check`) | Verifies `package.json` / `package-lock.json` parity and optionally asserts an exact `vX.Y.Z` tag match. |
| `scripts/check-commits.mjs` (`npm run commits:check`) | Strictly validates Conventional Commit formatting (`--message`, `--env`, `--range`, or `HEAD`), enforced in `.github/workflows/ci.yml` on PR titles and pushed commits. |
| `scripts/release.mjs` (`release:bootstrap` / `release:dry-run` / `release:apply`) | Previews or applies SemVer bumps from Conventional Commits since the latest `v*` tag, updates `package.json`, `package-lock.json`, and `CHANGELOG.md`, commits `chore(release): vX.Y.Z`, and creates an annotated local tag. |
| `scripts/release-notes.mjs` (`npm run release:notes`) | Extracts the `## [X.Y.Z]` section from `CHANGELOG.md` (with bootstrap fallback to `## [Unreleased]` when no releases exist yet). |
| `.github/workflows/release.yml` | Supports `workflow_dispatch` on `main` (default `auto` bootstraps without a valid baseline tag, then applies the next Conventional-Commit SemVer bump) and direct `vX.Y.Z` tag pushes. Runs audit/typecheck/coverage/build/release tests, pushes the prepared release commit/tag, packs the tarball + `.sha256` checksum, and creates or updates the GitHub Release via `gh`. npm registry publishing remains manual. |
