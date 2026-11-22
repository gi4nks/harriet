# Harriet Behavior Specifications

Implementation-linked behavior contracts for Harriet's host policy engine,
declarative configuration, persistence layer, canonical runtime, host adapters,
and CLI. Each specification cites source evidence and defines regression-oriented
Given/When/Then acceptance criteria. Read the [Harriet Handbook](../handbook.md)
for user and developer guidance.

The model may propose. Harriet's deterministic policy and runtime paths make
the decisions within their documented boundaries.

Cluster map: Config & Presets (`src/config/`) · Host Policy (`src/core/`) · Persistence
(`src/core/ledger.ts`, `src/core/facts-cache.ts`) · Canonical Runtime (`src/runtime/`) ·
Host Adapters (`src/adapters/`) · CLI (`src/cli/`) · Release (`src/release/`).

## Registry

| ID | Feature | Cluster | Status | Tests |
|----|---------|---------|--------|-------|
| SPEC-013 | Codex hook protocol | Adapters | **Implemented** — event-scoped JSON serialization, multi-nudge merging, `[harriet:<id>]` tags, cache invalidation | `src/adapters/codex.test.ts` |
| SPEC-014 | Policy configuration and CLI inspection | Config / CLI | **Implemented** — block+flow YAML/JSON parser, presets, XDG paths, `enabled: true|false`, `rules`/`lint`/`log` | `yaml.test`, `presets.test`, `paths.test`, `schema.test`, `rules.test`, `rule-source.test`, `harriet.test` |
| SPEC-015 | Host policy pipeline | Host Policy | **Implemented** — configurable facts, opt-in locales, bypass control, strict linting, UTF-8 budgets | `facts.test`, `triage.test`, `policy.test`, `defaults.test`, `test-commands.test`, `lint.test`, `core/orchestrator.test` |
| SPEC-016 | Session ledger and facts cache | Persistence | **Implemented** — XDG date-sharded JSONL, daily stats, TTL + ledger-size validated cache, `post_tool` invalidation | `ledger.test`, `facts-cache.test`, `facts.test` |
| SPEC-017 | Pi and OpenCode adapter contracts | Adapters | **Implemented** — session dedupe, `toolFacts`/`event: "stop"` parity, `createPiExtension` & `createOpenCodePlugin` | `pi.test`, `opencode.test` |
| SPEC-018 | Semantic versioning and releases | Release / CI | **Implemented** — stable SemVer, Conventional Commits CI validation, changelog notes extraction, and GitHub Release workflow | `semver.test`, `scripts/release.test.mjs` |
| SPEC-019 | Canonical HostRuntime, Claude Code, Antigravity & CLI DX | Runtime / Adapters / CLI | **Implemented** — unified stateful runtime, `claude-code` & `antigravity` adapters, `init`/`eval`/`doctor`/`stats` | `host-runtime.test`, `claude-code.test`, `antigravity.test`, `harriet.test` |

## Cross-cutting findings (SPEC-ISSUES.md)

See [`SPEC-ISSUES.md`](SPEC-ISSUES.md) for historical dispositions and resolved findings.
