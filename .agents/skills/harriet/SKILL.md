---
name: harriet
description: Develop and maintain Harriet, its deterministic policy engine, host adapters, CLI, and Lens integration. Use when changing Harriet code, rules, hooks, ledger storage, documentation, or integrations with Codex, OpenCode, Pi, or Lens.
---

# Harriet

Harriet is the deterministic execution and policy layer used by coding agents. The model may propose an action; Harriet validates and decides. Keep policy, state transitions, budgets, recovery, and audit records outside the model.

## Project workflow

1. Read `AGENTS.md`, `README.md`, and the relevant specification under `docs/specs/` before changing behavior.
2. Keep changes small and preserve existing worktree changes. Do not overwrite user edits or regenerate unrelated reports.
3. Keep the core deterministic and runtime-dependency-free. Host-specific input/output translation belongs in `src/adapters/`.
4. Add or update focused tests for changed behavior, including denial, malformed input, and failure paths where relevant.
5. Update the behavior spec and `docs/specs/SPEC-ISSUES.md` when behavior changes.
6. Run `npm test`, `npm run typecheck`, and `make build` for core or adapter changes. For docs-only edits, validate links and rendered HTML when available.

## Safety and persistence

- Never weaken a destructive-operation rule without explicit authorization.
- Keep ledger writes append-only and session-scoped; tests must inject temporary storage and never touch the user's real ledger.
- Treat `~/.harriet/rules.yaml` as user configuration. Preserve it during migrations and never replace it with defaults.
- Host hook files may contain unrelated user hooks. Make narrow edits and preserve their other entries.
- Harriet is not a filesystem sandbox; describe its policy boundary accurately.

## Integrations

- Codex CLI: `src/adapters/codex.ts` and `src/cli/harriet.ts`.
- OpenCode: `src/adapters/opencode.ts`.
- Pi: `src/adapters/pi.ts`.
- Lens consumes the package from `../harriet`; its internal `src/harness/` modules are integration code and retain that directory name.
- Global policy and ledger live under `~/.harriet/`; ephemeral facts cache lives under `/tmp/harriet/`.

## Naming and documentation

Use **Harriet** for the product, `harriet` for the CLI/package, `HARRIET_MODE` for the observe-only environment variable, and `.harriet` for persistent user data. Keep generic architectural uses of “harness” where they describe the pattern rather than the product. Update README, relevant specs, manuals, examples, and host configs together when changing public names or paths.
