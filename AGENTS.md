# Harriet — Agent Guidelines

## Overview

Deterministic policy guardrails and stateful verification hooks for coding agents, written in **pure Rust** (`edition = "2021"`).
Principle: **The model may propose. Harriet decides.** Policy evaluation, fact derivation, ledger persistence, and CLI hooks make zero LLM calls.

## Stack and Commands

- `make version` — Print current SemVer from `Cargo.toml`
- `make check` — Run `fmt`, `lint`, and `test`
- `make fmt` (`cargo fmt --check`)
- `make lint` (`cargo clippy --all-targets -- -D warnings`)
- `make test` (`cargo test` — unit + E2E tests in `tests/e2e.rs`)
- `make build` (`cargo build --release`)
- `make install` (`cargo install --path . --force`)
- `make package` (`dist/harriet-vX.Y.Z-<os>-<arch>.tar.gz` + `.sha256`)
- `make bump-patch|bump-minor|bump-major|bump-auto` / `make release-dry-run` / `make release-*`

## Architecture (`src/`)

- `config/` — `paths.rs` (XDG + `~/.harriet/rules.yaml`), `presets.rs` (`safety`, `verification`, `spec-driven`, `clarify`, `artifacts`), `schema.rs` (strict `deny_unknown_fields` YAML/JSON layering with `PartialHarrietConfig`, explicit `extends: []`, and `HARRIET_MODE`).
- `core/` — `facts.rs` (Git `--numstat` + `**` glob matcher + TTL facts cache + ledger facts), `triage.rs`, `policy.rs` (`path_glob`, `gate_rewrite`, `max_continuations`, `nudge_budget_bytes`, `explain_rule`), `test_commands.rs`, `ledger.rs` (append-only JSONL + `prune_ledger`), `lint.rs`, `rule_test.rs` (declarative `.harriet-tests.yaml` runner).
- `runtime/` — `host_runtime.rs` (canonical stateful event pipeline + `SessionStart`/`PostCompact` open-state restoration).
- `adapters/` — stdin/stdout protocol translators for `codex`, `claude-code`, `antigravity`, `opencode`, `pi` (including `updatedInput` for `gate_rewrite`), and canonical `eval` JSON for `lens`.
- `installer.rs` — safe, idempotent hook installer/uninstaller preserving unrelated user hooks.
- `main.rs` — CLI entry point (`init`, `install`, `uninstall`, `on`, `eval`, `explain`, `test`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`, `version`).

## Invariants (Critical)

1. **No LLM / network calls** in policy evaluation, triage, fact collection, or CLI hooks.
2. **Never touch real user config/ledger/hooks** (`~/.harriet/rules.yaml`, `~/.codex/hooks.json`, `~/.gemini/config/hooks.json`) in tests; use temp dirs.
3. **`harriet on` always fails open** on `stdout` (`{}` exit `0`) while surfacing diagnostics on `stderr`.
4. **`loop-break` sets `allow_bypass_permissions: false`** and must never be suppressed by `bypassPermissions`.
