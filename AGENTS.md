# Harriet — Agent Guidelines

## Overview

Deterministic execution and policy layer for LLM agents.
Principle: **The model may propose. Harriet decides.** State, validation,
progress, budgets, and recovery live outside the model: deterministic paths make
no LLM calls. Canonical project guide: `docs/handbook.md`; public overview:
`README.md`. Behavior contracts and acceptance criteria live in `docs/specs/`.

## Stack and Commands

- TypeScript ESM (`"type": "module"`, strict `tsconfig`), **zero runtime dependencies**.
- `make test` (Vitest), `make coverage` (Vitest V8 line/branch/function report),
  `make typecheck` (`tsc --noEmit`), `make build` (`tsc` → `dist/`).
- Demos: `make demo` (flight booking), `make demo-linkedin`, `make demo-greenhouse`,
  `make demo-omlx` (requires oMLX at `localhost:11434/v1` with `OMLX_API_KEY`).

## Architecture (`src/`)

- `state/` — immutable `ExecutionState` transitions and append-only `EventLog`.
- `dsl/` — `GoalSpec` → pure `(state) => boolean` predicates; structured errors → `REPAIR`.
- `progress/` — `P_t` = wΔgoal + w·IG + w·novelty + w·expected − w·regression − w·repetition − w·error.
- `tools/` — `ToolMetadata` (input/output schemas, produces/enables, retry policy) and validator.
- `recovery/` — `BudgetManager` + `RecoveryController` (`REPAIR`/`RECOVER`/`ESCALATE`/`ABORT`/`DONE`).
- `escalation/` — `UserRequestIntent` + factory, including terminal cases: budget, loop, no action, impossible.
- `context/` — `compileContext` with `TokenBudget`. `memory/` — `MemoryStore` and retention.
- `observability/` — `TraceRecorder` (all loop phases) and replay without an LLM.
- `llm/` — `parse.ts` (JSON proposal parser) and `omlx.ts` (zero-dependency
  OpenAI-compatible adapter for `localhost:11434/v1`).
- `orchestrator.ts` — `runTurn`: budget → LLM proposal → input/output validation → execution
  (retry + deadline) → goal/constraint satisfaction → progress evaluation → decision.

## Invariants (Critical)

1. **Zero runtime dependencies** in `src/`. No external imports (Node built-ins and `fetch` only).
2. **No LLM calls** in progress, recovery, escalation, or validation — all are deterministic.
3. State transitions ALWAYS go through `StateManager` + `EventLog` (immutability + audit).
4. The model cannot mark goals as satisfied, change budgets, or rewrite facts.
5. Tool facts = `VERIFIED`; user input = `EXPLICIT`.
6. The harness enforces budgets: turns/tool calls/repair/recovery/wall time/same failure;
   `estimatedCostRemaining` is nominal accounting (1 unit per turn/call).
7. Fallback fact key without `produces`: `${tool}.result` — NEVER use domain keys (e.g. `flights`).
8. Repeating `reply` for `sameFailureLimit` consecutive turns → `ESCALATED` `NO_ACTION`.
9. The harness auto-satisfies constraints (fact/value match) BEFORE predicate evaluation.

## Testing

- Test counts and coverage are measured in CI on Node.js 22; local coverage command is `make coverage`.
  Orchestrator tests use scripted `LlmProposal[]`; LLM tests mock `fetch`.
- Coverage excludes only the export barrel and three type-only declaration modules;
  the exclusions are documented in `vitest.config.ts`.
- CI gates: 90% statements, 90% lines, 90% functions, and 85% branches.
- Add a test for every new policy path. Coverage is reported but no percentage gate
  is enforced until a stable baseline has been reviewed.

## Status (2026-08-08)

- Hardening complete: structured escalation, wall-time + cost enforcement, constraint
  wiring, per-phase traces, no-op detection, generic fallback facts, oMLX adapter.
- Open: OpenAI/Anthropic adapters are not needed (oMLX/Ollama cover self-hosting);
  real pricing is not modeled; `USER_RESPONSE` (resume after escalation) is not wired
  into the loop; constraints are exposed through dependencies only, not user input.

## Spec-Driven Development (2026-08-08)

- Baseline specs in `docs/specs/` — `SPEC-INDEX.md` (registry + cluster map),
  `SPEC-ISSUES.md` (cross-cutting discrepancies), `_TEMPLATE.md`.
- **SPEC-001…012** = embedded-engine baseline reverse-engineered from code;
  **SPEC-013…017** = host adapters, policy, persistence, and integrations.
  Specs use `path:line` evidence, ≥3 GWT criteria, and §9 open questions —
  never invent behavior.
- The harness is the ENGINE: Lens specs (`SPEC-101…107`) describe integration targets;
  Harriet specs describe the engine itself. No target specs belong here.
- **Before any implementation or bug fix, perform a spec impact check before editing source:**
  consult `docs/specs/SPEC-INDEX.md`, identify the owning spec for the affected behavior,
  and compare the requested change with its current contract. Update that spec's status,
  evidence, and Given/When/Then criteria when behavior or scope changes. If no spec owns
  the behavior, add one using `_TEMPLATE.md`, assign the next ID in `SPEC-INDEX.md`, and
  record any discovered discrepancy in `SPEC-ISSUES.md`. For changes with no observable
  contract impact (for example, formatting or a purely internal refactor), record
  `Spec impact: none` in the change summary instead of creating a needless spec.
- This is a required contributor/agent workflow, not an automated CI gate. Do not claim
  the check passed unless the relevant spec was actually reviewed.
- The built-in `spec-preflight` prompt rule reinforces this workflow for recognized
  `fix`/`implement`/`add` intents. It is a reminder only; it cannot verify which spec
  was read or prevent a source edit by itself.
- When behavior changes: update the relevant spec (status + GWT) and `SPEC-ISSUES` entries;
  when a fix lands, mark the issue fixed with the date.

## Change Log

| Date | Change |
|------|--------|
| 2026-08-08 | Hardening: structured terminal escalation, wall-time/cost enforcement, auto-satisfied constraints, complete tracing, no-op detection, `${tool}.result` fallback, oMLX adapter, AGENTS.md |
| 2026-08-08 | Baseline specs SPEC-001…012 + SPEC-INDEX + SPEC-ISSUES (9 issues: LlmProposal type location, hard-coded trace latency 0, repeated goal-spec fixed, in-flight wall-time gap, nominal cost, unwired ToolRegistry, validator accepted unknown types, unwired MemoryStore, oMLX lacked timeout) |
| 2026-08-08 | Fix: goal+progress context projection (root cause of repeated `goal_spec`, found live) + redundant `goal_spec` → `NO_ACTION`; dist rebuilt for Lens |
| 2026-08-08 | feat: `ToolMetadata.policyCheck` (pre-execution policy gate), budgeted `POLICY_VIOLATION` escalation + `REPAIR`, `OrchestratorDeps.onTurn`, consumable package (`main`/`types`) |
| 2026-09-17 | feat (Harriet): core triage/policy/ledger/orchestrator, Codex/OpenCode/Pi adapters, `harriet` CLI shim (bin + dist), `npm link` on PATH |
| 2026-09-18 | feat Part D UC-1…6: `DEFAULT_RULES_SOURCE` (clarify-deictic, feature-report, spec-sync, loop-break, deny-secrets/env), `templates/`, `ambiguous` band alias, session-scoped dedupe (`emittedFromHistory`, gates exempt), `ledger.{recordToolResult,compileOpenState,owedFromLedger}`, Codex `post_compact` open state, CLI fallback to defaults. 292 tests |
| 2026-09-18 | feat Part E G-1…6 (partial E2): triage confidence + fail-open `classifyOpen` + `stage2` seam (`runStage2Budgeted`, budget/timeout/fail-open), `harriet lint` (lint.ts, non-commutative), experimental OpenCode pin test, unique `[harness:<ruleId>]` tag + per-session nudge cap (500B), facts cache `/tmp/harriet/<sid>/facts.json` (prompt-time without Git, warm at tool time). Deferred: offline tuner + real stage-2 model |
| 2026-09-19 | F1 P0 observe-only: core and adapters calculate/record candidate actions without enforcement; persistent date-sharded ledger, CLI `HARRIET_MODE=observe`, Codex ledger wiring and post-edit observations (TypeScript, Vitest; `src/core/orchestrator.ts`, `src/adapters/{codex,opencode,pi}.ts`, `src/cli/harriet.ts`) |
| 2026-09-19 | Local installation complete: Codex hook merged with backup, OpenCode plugin and Pi extension installed with absolute imports from local `dist/`; safety deny smoke test passed (Node.js, Codex hooks, OpenCode, Pi; `~/.codex/hooks.json`, `~/.config/opencode/plugins/harriet.js`, `~/.pi/agent/extensions/harriet.ts`) |
| 2026-09-19 | SPEC-005 aligned with current RecoveryController: DONE takes priority when goals are satisfied, RECOVER/ESCALATE for regression/stagnation/loop, GWT updated (Markdown, TypeScript; `docs/specs/SPEC-005-recovery-controller.md`, `src/recovery/controller.ts`, `src/recovery/directives.ts`, `AGENTS.md`) |
| 2026-09-19 | P0 refactoring: LLM deadline with AbortSignal, oMLX timeout, auto-registered ToolRegistry, MemoryStore projected into context, strict validator for unknown types, real trace latency (TypeScript, Vitest; `src/orchestrator.ts`, `src/llm/omlx.ts`, `src/tools/validator.ts`, `src/memory/memory.ts`, `docs/specs/SPEC-ISSUES.md`) |
| 2026-09-19 | Complete operator manual: architecture, installation, rules, use cases, debugging and limits; added PostToolUse Bash to feed the Codex loop breaker (Markdown, Codex hooks; `docs/harriet-manual.md`, `src/adapters/codex.ts`, `docs/codex-hooks.example.json`, `~/.codex/hooks.json`) |
| 2026-09-28 | Extended policy: test-sync, post-edit verification and completion claim; destructive Git/force-push deny list; DSL facts for tests, changelog and reply verification (TypeScript, YAML policy, Markdown; `src/core/{defaults,policy,facts,triage}.ts`, `README.md`) |
| 2026-09-28 | Extensible YAML policy with `# extends: defaults`: add or override rules by ID, lint the resulting policy; aligned README and manuals (TypeScript, Vitest, Markdown; `src/core/rule-source.ts`, `src/core/{orchestrator,lint}.ts`, `src/cli/harriet.ts`, `docs/harriet-manual.md`) |
| 2026-09-28 | Codex Stop fix: follow-up context serialized as a supported continuation (`decision:block` + `reason`), with regression and issue recorded (TypeScript, Vitest; `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-ISSUES.md`, `docs/harriet-manual.md`) |
| 2026-10-07 | `test-after-edits` fix: PostToolUse Bash records recognized successful tests in the ledger and clears verification debt (TypeScript, Vitest; `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-ISSUES.md`, `docs/harriet-manual.md`) |
| 2026-10-10 | Codex PostCompact fix: avoid unsupported `hookSpecificOutput` and restore context through SessionStart(source=compact); added SPEC-013 (TypeScript, Vitest, Codex hooks; `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-013-codex-hook-protocol.md`, `docs/codex-hooks.example.json`) |
| 2026-10-11 | `test-after-edits` fix: recognize Make targets with test prefixes/suffixes such as `make frontend-test`, avoiding nudges after successful suites; aligned README and ISSUE-011 (TypeScript, Vitest, Codex hooks; `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `README.md`, `docs/specs/SPEC-ISSUES.md`) |
| 2026-10-18 | Renamed product, package and CLI to Harriet; updated adapters, storage and guides. |
| 2026-10-18 | Prepared the public Gitea repository: complete project README, architecture aligned with real modules, local session data excluded. |
| 2026-10-19 | Policy customization and inspection: disable rules by ID, layer project policy for Codex/Pi/OpenCode, and add `harriet rules` / `harriet log` (TypeScript, Vitest; `src/core/policy.ts`, `src/core/rule-source.ts`, `src/config/`, adapters, CLI, docs). |
| 2026-10-19 | Consolidated operator, architecture, and embedded-engine guidance into `docs/handbook.md`; added missing host-policy, ledger/cache, and Pi/OpenCode adapter contracts (Markdown; `README.md`, `docs/handbook.md`, `docs/specs/SPEC-015` through `SPEC-017`). |
| 2026-10-19 | Added a mandatory pre-implementation spec impact check for feature work and bug fixes, with a no-contract-change path for internal-only edits (Markdown; `AGENTS.md`, `docs/handbook.md`). |
| 2026-10-19 | Added a per-request `spec-preflight` policy reminder and Italian intent detection; corrected orchestrator/oMLX deadline specs to match implementation (TypeScript, Vitest, Markdown; `src/core/{defaults,policy,triage}.ts`, `docs/specs/SPEC-008`, `SPEC-012`, `SPEC-015`). |
| 2026-10-19 | Closed remaining tracked findings: UTF-8 policy budgets, provider-reported token tracing, and proposal type ownership; added coverage reporting and CI quality gates; licensed under MIT (TypeScript, Vitest, GitHub Actions, Markdown; `src/llm/`, `src/core/orchestrator.ts`, `docs/specs/`, `.github/workflows/ci.yml`, `LICENSE`). |
| 2026-10-19 | Added stable SemVer release tooling: Conventional Commit bump selection, synchronized package versions, changelog promotion, annotated local tags, preview/apply/bootstrap commands, and tag validation in CI (TypeScript, Node.js, GitHub Actions; `src/release/`, `scripts/`, `CHANGELOG.md`, `docs/specs/SPEC-018*`). |
| 2026-10-21 | Added Gitea Actions CI matching GitHub quality gates and release-tag validation (Gitea Actions, Node.js, Markdown; `.gitea/workflows/ci.yml`, `docs/specs/SPEC-018-semantic-versioning-and-releases.md`). |
| 2026-10-30 | Fixed `trailingSameFailures` reset on intervening tool/test success, eliminated duplicate Codex fact collection and redundant Git calls on `pre_tool`, removed hardcoded Harriet paths from `clarify-deictic`, and gated `spec-preflight`/`spec-sync` on `specs_present: true` (TypeScript, Vitest, Markdown; `src/core/{facts,defaults,policy,triage}.ts`, `src/adapters/codex.ts`, `src/cli/harriet.ts`, `docs/specs/{SPEC-013,SPEC-015,SPEC-016,SPEC-ISSUES}.md`). |
