# Harriet

Deterministic execution policy guardrails and stateful verification hooks for coding agents, distributed as a single pure-Rust binary.

**Principle:** *The model may propose. Harriet decides.* Policy evaluation, fact derivation, budgets, and append-only ledger persistence live outside the model with zero LLM or network calls.

## Installation

```sh
make install
```

Installs the `harriet` binary to `~/.cargo/bin/harriet`.

## Quick Start

```sh
# 1. Initialize project config (.harriet.yaml)
harriet init --host claude-code --presets safety,verification

# 2. Safely merge Harriet hooks into your host CLI config (preserves other hooks)
harriet install --host claude-code   # or: codex | antigravity

# 3. Validate config, rules, and environment
harriet doctor
harriet lint
harriet rules

# 4. Evaluate or explain a rule locally
harriet eval --tool Bash --args "git push --force origin main" --explain
harriet explain deny-force-push --tool Bash --args "git push --force origin main"
```

## CLI Commands

| Command | Description |
|---------|-------------|
| `harriet init [--host <host>] [--presets ...] [--format yaml\|json] [--dir <path>] [--force]` | Scaffold `.harriet.yaml` / `.harriet.json` (never overwrites `~/.harriet/rules.yaml`). |
| `harriet install --host <claude-code\|codex\|antigravity> [--target <path>]` | Idempotently merges Harriet hooks into host JSON while preserving unrelated user hooks. |
| `harriet uninstall --host <claude-code\|codex\|antigravity> [--target <path>]` | Cleanly removes Harriet hooks without touching other user hooks. |
| `harriet on [--host <host>] <event>` | Hook runtime reading stdin JSON and printing decision JSON on stdout (always fails open `{}` exit `0`). Supports `gate_rewrite` via `updatedInput`. |
| `harriet eval [--tool <name> --args <cmd>] [--event <ev> --prompt <text>] [--explain]` | Canonical JSON evaluation (`decision`, `band`, `actions`, plus optional per-rule `explanations`). |
| `harriet explain <rule-id> [--tool <name> --args <cmd>] [--event <ev> --prompt <text>]` | Detailed breakdown of why a rule matched or did not match. |
| `harriet test [file]` | Runs declarative rule test cases (defaults to `.harriet-tests.yaml`). |
| `harriet log [n] [--session <id>] [--host <host>] [--band <band>] [--json] [--prune <days>]` | Inspects, filters, exports as JSON, or prunes append-only JSONL ledger records. |
| `harriet doctor` / `harriet rules` / `harriet lint` | Health check, active rule listing, and static regex/schema validation. |
| `harriet status [--session <id>]` / `harriet stats` / `harriet version` | Session counters, ledger summary, and binary SemVer version. |

## Rule Features

- **File-level `Edit`/`Write` protection (`path_glob`)**: Match nested paths with `**` (e.g. `**/.env*`, `**/migrations/**`).
- **Command rewriting (`gate_rewrite`)**: Use `rewrite_pattern` and `rewrite_replace` in `then` to safely rewrite shell commands (e.g. `git push --force` -> `git push --force-with-lease`) via `updatedInput` on Claude Code, Codex, and Antigravity.
- **Declarative rule testing (`harriet test`)**: Define expected `band`, `decision`, `matched_rule`, and `rewritten_args` in `.harriet-tests.yaml`.
- **Strict schema & layering**: Unknown YAML/JSON keys are rejected at parse time; explicit `extends: []` clears default presets.
- **Unbypassable loop protection**: `loop-break` (`allow_bypass_permissions: false`) blocks after 3 identical tool failures even under `bypassPermissions`.
- **Context restoration**: `SessionStart` and `PostCompact` automatically restore open session state within `openStateMaxChars`.

## Environment Overrides

- `HARRIET_MODE=observe` — Downgrades all decisions to `pass` while still logging matches to the ledger.
- `HARRIET_CONFIG` / `HARRIET_CONFIG_DIR` / `HARRIET_HOME` / `HARRIET_STATE_DIR` / `HARRIET_CACHE_DIR`.

## Build, Test & Semantic Versioning

```sh
make version          # Print current SemVer
make check            # cargo fmt --check + clippy -D warnings + cargo test
make package          # Build dist/harriet-vX.Y.Z-<os>-<arch>.tar.gz + .sha256
make release-dry-run  # Preview next SemVer bump from Conventional Commits
make bump-minor       # Bump Cargo.toml, Cargo.lock & CHANGELOG.md (no commit)
make release-minor    # Check + bump + commit + tag
```

See [docs/handbook.md](docs/handbook.md) and [docs/examples/harriet.full.yaml](docs/examples/harriet.full.yaml) for the full configuration reference.
