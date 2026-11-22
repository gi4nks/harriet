# Harriet — Agent Guidelines

## Overview

Deterministic policy guardrails and stateful verification hooks for coding agents.
Principle: **The model may propose. Harriet decides.** Policy evaluation, fact derivation,
budgets, and ledger persistence live outside the model and make zero LLM calls.

- Public overview: `README.md`
- Operator and architecture guide: `docs/handbook.md`
- Behavior contracts: `docs/specs/SPEC-INDEX.md`

## Stack and Commands

- TypeScript ESM (`"type": "module"`, strict `tsconfig`), **zero runtime dependencies**.
- `npm run typecheck` (`tsc --noEmit`)
- `npm test` (build + Vitest + release tests)
- `npm run test:coverage` (V8 coverage report; gates: 90% statements, 85% branches, 90% functions, 90% lines)
- `make build` (`tsc` → `dist/` + executable CLI binary)
- `npm pack --dry-run` (verify publish artifact contents)

## Architecture (`src/`)

- `config/` — zero-dependency block+flow YAML & JSON parser (`yaml.ts`), composable presets (`presets.ts`), XDG-aware paths (`paths.ts`), schema validation & layering (`schema.ts`, `rules.ts`).
- `core/` — `facts.ts` (Git + ledger fact derivation), `triage.ts` (locale-aware prompt triage), `policy.ts` (condition matching, bypass gating, dedupe, lint), `test-commands.ts`, `facts-cache.ts` (TTL + ledger-size validated cache), `ledger.ts`, `orchestrator.ts` (prompt/tool turn runner & budgets).
- `runtime/` — `host-runtime.ts` (canonical stateful event pipeline shared across hosts).
- `adapters/` — thin host protocol translators (`claude-code.ts`, `codex.ts`, `antigravity.ts`, `opencode.ts`, `pi.ts`).
- `cli/` — `harriet.ts` (`init`, `on`, `eval`, `doctor`, `rules`, `lint`, `log`, `status`, `stats`).
- `release/` — SemVer parsing and Conventional Commit release helpers.

## Invariants (Critical)

1. **Zero runtime dependencies** in `src/`. Only Node built-ins (`node:*`) and internal modules.
2. **No LLM calls** anywhere in policy, triage, fact collection, runtime, or CLI paths.
3. Tests must inject I/O or use disposable temp directories — never touch real user config/ledger/cache paths.
4. `harriet on` always fails open on `stdout` (`{}` exit `0`) while surfacing config/JSON diagnostics on `stderr`.
5. `loop-break` sets `allow_bypass_permissions: false` and must not be suppressed by `bypassPermissions`.

## Spec-Driven Workflow

- Before changing runtime behavior, consult `docs/specs/SPEC-INDEX.md` and compare the change with the owning specification (`SPEC-013`…`SPEC-019`).
- Update the owning spec (status, evidence, Given/When/Then criteria) or add a new spec from `docs/specs/_TEMPLATE.md` when behavior changes; update `docs/specs/SPEC-ISSUES.md` when resolving discrepancies.
- For internal-only refactors with no contract change, record `Spec impact: none`.
- Record user-facing changes under `[Unreleased]` in `CHANGELOG.md`.
