# Harriet — Repository Context

> Keep this file short (under 100 lines). Link detailed rules from `.flow.toml` `[context.rules]`.

## Architecture

Deterministic policy guardrails and stateful verification hooks for coding agents, in pure Rust (`edition = "2021"`).
Principle: **the model may propose; Harriet decides.** Policy evaluation, fact derivation, ledger persistence, and CLI hooks make zero LLM calls.

- `src/config/` — config layering: `paths.rs` (XDG + `~/.harriet/rules.yaml`), `presets.rs` (`safety`, `verification`, `spec-driven`, `clarify`, `artifacts`), `schema.rs` (strict `deny_unknown_fields` YAML/JSON, `PartialHarrietConfig`, explicit `extends: []`, `HARRIET_MODE`).
- `src/core/` — engine internals:
  - `facts.rs` — Git `--porcelain` touched files and `--numstat` diff-line facts, `**` glob matcher, TTL facts cache, ledger facts.
  - `policy.rs` — rule evaluation (`path_glob`, `gate_rewrite`, `max_continuations`, `nudge_budget_bytes`, `explain_rule`).
  - `triage.rs` — deterministic prompt triage (`triage_prompt`/`TurnFacts`: token count, EN/IT deictics, intent, completion claims).
  - `test_commands.rs`, `ledger.rs` (append-only JSONL sharded per day as `day-<YYYYMMDD>.jsonl` + `prune_ledger`), `lint.rs`, `rule_test.rs` (declarative `.harriet-tests.yaml` runner).
- `src/runtime/` — `host_runtime.rs`: canonical stateful event pipeline; `SessionStart`/`PostCompact` open-state restoration.
- `src/adapters/` — stdin/stdout protocol translators for `codex`, `claude-code`, `antigravity`, `opencode`, and `pi` (incl. `updatedInput` for `gate_rewrite`); `serialize_canonical` serves `harriet eval`.
- `src/installer.rs` — safe, idempotent hook installer/uninstaller preserving unrelated user hooks.
- `src/main.rs` — CLI entry: `init`, `on`, `eval`, `explain`, `test`, `install`, `uninstall`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`, `version`.
- `tests/` — unit + E2E tests (`tests/e2e.rs`, run via `cargo test`).
- `docs/` — documentation and ADRs (`docs/adr/`).
- `scripts/` — release and SemVer helpers (`bump-version.py`).

## Shared Helpers (Reuse First)

Before writing new logic, check for existing helpers:

- **Config loading**: reuse `config/paths.rs` (XDG resolution) and `config/schema.rs` (strict parsing); never parse YAML ad hoc.
- **Git facts**: reuse `core/facts.rs` (`git_touched_files`, `git_diff_lines`) — do not shell out to git elsewhere.
- **Rule evaluation**: extend `core/policy.rs` primitives instead of duplicating glob/gate logic.
- **Ledger writes**: go through `core/ledger.rs` (append-only JSONL) — never write ledger files directly.
- **Adapter translation**: add new host support in `adapters/` only; core must stay host-agnostic.
- **Declarative rule tests**: use `.harriet-tests.yaml` via `core/rule_test.rs` rather than hand-written assertions when testing rule behavior.

## Domain Invariants

1. **No LLM / network calls** in policy evaluation, triage, fact collection, or CLI hooks.
2. **Never touch real user config/ledger/hooks** (`~/.harriet/rules.yaml`, `~/.codex/hooks.json`, `~/.gemini/config/hooks.json`) in tests; use temp dirs.
3. **`harriet on` always fails open** on stdout (`{}` exit `0`) while surfacing diagnostics on stderr.
4. **`loop-break` sets `allow_bypass_permissions: false`** and must never be suppressed by `bypassPermissions`.
5. Always pass `make check` (`cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`).
6. Write all documentation, ADRs, and commit messages in English.
7. Install locally via `make install` (`cargo install --path . --force`).

<!-- Local dev environment only — remove or comment out for repositories outside this environment -->
- To publish an HTML report to PicoT, write `.tmp-report-<topic>.html` in the repo root and run `picot-upload .tmp-report-<topic>.html <topic>` (verifies SHA-256 and deletes the local file).

## ADR Index

- **ADR-0001** — Deterministic Policy Core: zero LLM/network in eval, triage, and facts.
- **ADR-0002** — Strict Config Layering: `deny_unknown_fields`, explicit `extends: []`, `HARRIET_MODE` presets.
- **ADR-0003** — Fail-Open Hook Protocol: stdout `{}` exit 0, diagnostics on stderr; `loop-break` never bypassable.
- **ADR-0004** — Append-Only JSONL Ledger with Pruning and Fact TTL Cache.
- **ADR-0005** — Safe Installer: idempotent, preserves unrelated user hooks.
- **ADR-0006** — Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation.
- **ADR-0007** — Declarative Rule Testing via `.harriet-tests.yaml`.
- **ADR-0008** — Deterministic Prompt Triage and Graduated Response Bands (`Pass`/`Nudge`/`Block`).
- **ADR-0009** — Bounded, Deduplicated Nudges (per-fact signature dedup, budgeted bytes, continuation cap).
- **ADR-0010** — Fail-Closed Config Resolution with Fail-Open Hook Output (unknown presets error in CLI, `{}` on stderr-diagnosed hook stdout).
