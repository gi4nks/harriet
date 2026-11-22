---
name: harriet
description: Develop and maintain Harriet, its deterministic host policy engine, runtime, adapters, configuration, and CLI. Use when changing Harriet rules, adapters, storage, documentation, or integrations with Claude Code, Codex, OpenCode, Pi, or Antigravity.
---

# Harriet

Harriet is the deterministic policy guardrail layer for coding agents. The model may propose an action; Harriet evaluates facts and rules and decides what the host adapter should apply. Keep policy evaluation, fact derivation, budgets, and audit records outside the model.

## Project workflow

1. Read `AGENTS.md`, `README.md`, and the relevant specification under `docs/specs/` before changing behavior.
2. Keep changes small and focused. Preserve user edits and unrelated reports.
3. Keep the core deterministic and runtime-dependency-free (`node:*` built-ins only in `src/`). Host-specific input/output translation belongs in `src/adapters/`.
4. Add or update focused tests for changed behavior, including denial, malformed input, and failure paths.
5. Update the behavior spec and `docs/specs/SPEC-ISSUES.md` when behavior changes.
6. Run `npm test`, `npm run typecheck`, `npm run test:coverage`, and `make build` after code changes.

## Safety and persistence

- Never weaken a destructive-operation rule without explicit authorization.
- Keep ledger writes append-only and session-scoped; tests must inject temporary storage or I/O and never touch real user directories.
- Treat user global config (`$HARRIET_CONFIG` / `$XDG_CONFIG_HOME/harriet/` / `~/.config/harriet/` / `~/.harriet/rules.yaml`) as user data. Never overwrite it unexpectedly.
- Host hook files may contain unrelated user hooks. Preserve existing entries when generating or merging snippets.
- Harriet is not an operating-system sandbox; describe its policy boundary accurately.

## Integrations

- Canonical runtime: `src/runtime/host-runtime.ts`.
- Claude Code: `src/adapters/claude-code.ts`.
- Codex CLI: `src/adapters/codex.ts` and `src/cli/harriet.ts`.
- Antigravity: `src/adapters/antigravity.ts` and `src/cli/harriet.ts`.
- OpenCode: `src/adapters/opencode.ts`.
- Pi: `src/adapters/pi.ts`.
- Config uses XDG-aware paths with `HARRIET_*` overrides and legacy `~/.harriet/` fallback.

## Naming and documentation

Use **Harriet** for the product, `harriet` for the CLI/package, `HARRIET_MODE` for the observe-only environment variable, and `[harriet:<ruleId>]` for injected rule tags. Keep generic architectural uses of "harness" where describing the pattern rather than the product.
