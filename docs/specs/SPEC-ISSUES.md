# SPEC-ISSUES — Harriet cross-cutting findings

Discrepancies, dead code, and open questions found while reverse-engineering
the harness baseline (2026-08-08). Each entry cites `path:line` evidence.
Status: Closed or explicitly accepted by design. Historical dispositions are
recorded below; current code/spec gaps are tracked as new issues.

The host policy pipeline, session persistence, and Pi/OpenCode adapter
contracts were previously implemented but had no owning feature specs. Those
coverage gaps are now documented in SPEC-015, SPEC-016, and SPEC-017; this is
specification coverage, not a claim that the underlying code changed.

## Orchestrator

- **ISSUE-001 — Proposal type ownership** — **Fixed 2026-10-19**: `LlmProposal`
  and optional provider usage now live in `src/llm/proposal.ts`; the orchestrator
  re-exports the proposal type for compatibility, and the parser imports it
  from the LLM boundary. The type dependency no longer points into the loop.
- **ISSUE-002 — Trace `LLM_PROPOSAL` token accounting** — **Fixed 2026-10-19**:
  LLM proposals can carry optional provider usage; the oMLX adapter maps
  `prompt_tokens` / `completion_tokens`, and traces record those values.
  Providers that omit usage leave token fields absent instead of reporting
  misleading zeroes. Cross-provider pricing is outside scope; no cost is
  inferred from token counts.
- **ISSUE-003 — Goal-spec re-proposal loop (fixed 2026-08-08)** — before the
  fix, a model re-proposing an identical goal_spec burned the whole turn budget
  (BUDGET_EXHAUSTED). Now redundant goal_specs (same compiled signatures) count
  as no-ops and escalate NO_ACTION after `sameFailureLimit`
  (src/orchestrator.ts:313-330). Root cause was the context projection: buildContext
  now includes goal predicates + progress (src/orchestrator.ts:99-112). ✅ Fixed.

## Recovery

- **ISSUE-004 — Wall-time budget during in-flight LLM calls** — **Fixed 2026-09-19**:
  `Orchestrator.planWithDeadline` propagates an `AbortSignal`, enforces the absolute
  deadline, and escalates deterministically; the oMLX adapter now honors the signal
  and has its own per-call timeout. Generic adapters still need to honor the signal
  for transport-level cancellation.
- **ISSUE-005 — Nominal cost accounting** — **Accepted by design 2026-10-19**:
  `spendTurn`/`spendToolCall` decrement `estimatedCostRemaining` by one policy
  unit each (`src/recovery/budgets.ts`); this is a deterministic workload cap,
  not a currency or provider-price estimate. The field name and docs must retain
  that distinction. No live pricing is claimed.

## Tools

- **ISSUE-006 — `tool-registry.ts` was thin** — **Fixed 2026-09-19**: the orchestrator
  owns an authoritative `ToolRegistry`, registers legacy `toolMetadata` into it for
  compatibility, and resolves metadata through the registry.
- **ISSUE-007 — validator unknown schema types** — **Fixed 2026-09-19**: unknown
  `type` values now fail validation instead of silently accepting the value.

## Context / memory

- **ISSUE-008 — MemoryStore loop integration** — **Fixed 2026-09-19**: an optional
  `MemoryStore` is projected into `buildContext`; the context compiler remains the
  token-budgeted seam. Lens persistence remains a separate integration concern.

## Adapters

- **ISSUE-009 — oMLX adapter streaming** — **Accepted as out of scope 2026-10-19**:
  the adapter uses complete JSON responses because Harriet parses one structured
  proposal per model turn and has no token-stream consumer. Timeout and caller
  abort are enforced. Streaming can be reconsidered if a host needs incremental
  proposal display; it is not an open reliability defect today.
- **ISSUE-010 — Codex Stop context used a non-supported output shape** — **Fixed
  2026-09-28**: serializing an adapter `context` result as
  `hookSpecificOutput.additionalContext` for the `Stop` event caused Codex to
  reject the hook output. `Stop` now serializes context as the supported
  `decision: "block"` + `reason` continuation shape
  (`src/adapters/codex.ts`; `src/adapters/codex.test.ts`).
- **ISSUE-011 — Successful test commands did not clear `test-after-edits`** —
  **Fixed 2026-10-11**: the Codex PostToolUse Bash adapter records `test_run`
  for successful recognized test commands, including project Make targets such
  as `make frontend-test`. The 2026-10-07 fix recognized only an exact `make
  test` target, so project-specific targets left verification debt open. Failed
  commands still do not clear the debt (`src/adapters/codex.ts`;
  `src/adapters/codex.test.ts`).
- **ISSUE-012 — Codex PostCompact emitted an unsupported output field** — **Fixed
  2026-10-10**: Codex rejects `hookSpecificOutput` from `PostCompact`, producing
  `hook returned invalid PostCompact hook JSON output`. The adapter now passes
  with common fields only; open state is restored through
  `SessionStart(source=compact)`, whose event supports `hookSpecificOutput`
  (`src/adapters/codex.ts`; `src/adapters/codex.test.ts`). The example hook config
  no longer registers `PostCompact`.

## Policy configuration and operations

- **ISSUE-013 — No disabled-only rule override** — **Fixed 2026-10-19**:
  policy files could add/replace rules by ID but could not remove a built-in
  while retaining the rest of the defaults. `enabled: false` now removes that
  rule from the effective set, including an override containing only `id` and
  `enabled` (`src/core/policy.ts`, `src/core/rule-source.ts`).
- **ISSUE-014 — Project policy discovery differed by host** — **Fixed
  2026-10-19**: Codex, Pi, and OpenCode now use the same built-in → global →
  project resolver. Project policy overlays the effective global rules by ID;
  `.harriet.yaml` is preferred over `rules.yaml` (`src/config/rules.ts`, host
  adapters, `src/cli/harriet.ts`).
- **ISSUE-015 — Active policy and ledger were hard to inspect** — **Fixed
  2026-10-19**: added `harriet rules` to show loaded sources and effective rules,
  and `harriet log` to show the latest non-pass rows
  (`src/cli/harriet.ts`).

## Host policy accounting

- **ISSUE-016 — Nudge budget used UTF-16 code units** — **Fixed 2026-10-19**:
  `runTurn` now measures the UTF-8 byte length of the actual adapter text
  (`text`, or `textRef` fallback), uses that value for budget enforcement and
  records the same count in the ledger. Regression coverage includes emoji and
  non-ASCII references (`src/core/orchestrator.ts` and its tests).

## Issue-to-spec map

| Issue | Spec (fix target) | Status |
|---|---|---|
| 001 | SPEC-009 / LLM boundary | ✅ Fixed 2026-10-19 |
| 002 | SPEC-011 | ✅ Fixed for reported usage; absent when provider omits it |
| 003 | SPEC-008 | ✅ Fixed 2026-08-08 |
| 004 | SPEC-008 | ✅ Fixed 2026-09-19 (signal + deadline; generic transports must honor signal) |
| 005 | SPEC-004 | ✅ Accepted by design: nominal workload units, no pricing claim |
| 006 | SPEC-007 | ✅ Fixed 2026-09-19 |
| 007 | SPEC-007 | ✅ Fixed 2026-09-19 |
| 008 | SPEC-010 | ✅ Fixed 2026-09-19 |
| 009 | SPEC-012 | ✅ Accepted scope: non-streaming structured proposal contract |
| 010 | — (Codex host protocol) | ✅ Fixed 2026-09-28 |
| 011 | — (Codex verification ledger) | ✅ Fixed 2026-10-11 |
| 012 | SPEC-013 | ✅ Fixed 2026-10-10 |
| 013 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 014 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 015 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 016 | SPEC-015 | ✅ Fixed 2026-10-19: UTF-8 byte accounting |
| 017 | SPEC-018 | ✅ Fixed 2026-10-19 |
| 018 | SPEC-016 | ✅ Fixed 2026-10-30: `trailingSameFailures` resets on intervening tool/test success |
| 019 | SPEC-013 / SPEC-016 | ✅ Fixed 2026-10-30: single fact collection per policy event; tool gates skip Git |
| 020 | SPEC-015 | ✅ Fixed 2026-10-30: workspace-neutral `clarify-deictic` and `specs_present` guard |

## Release engineering

- **ISSUE-017 — No consistent version/release contract** — **Fixed 2026-10-19**:
  package version, lockfile, changelog, and release tags had no documented
  SemVer workflow. Added SPEC-018, a Conventional Commit release helper with
  dry-run/apply/bootstrap modes, focused SemVer tests, and CI tag validation.

## Host policy facts and defaults (2026-10-30)

- **ISSUE-018 — `trailingSameFailures` ignored intervening successful tool runs** —
  **Fixed 2026-10-30**: `src/core/facts.ts` filtered session history to
  `event === "failure"` before counting trailing identical signatures, so
  non-consecutive failures separated by successful `tool_result` or passing
  `test_run` events accumulated across a session and could permanently trip
  `loop-break` (`src/core/facts.ts`, `src/core/facts.test.ts`). Successful tool
  and passing test outcomes now reset the trailing failure streak.
- **ISSUE-019 — Redundant fact collection and Git subprocesses on Codex events** —
  **Fixed 2026-10-30**: `handleCodexEvent` invoked `deps.collect` unconditionally
  at entry and a second time on `pre_bash`/`pre_edit`, while `collectForEvent`
  ran live Git status/diff commands on tool events even though `evaluateTool`
  uses only ledger counters (`src/adapters/codex.ts`, `src/cli/harriet.ts`,
  `src/core/facts.ts`). Fact collection now runs at most once and only on
  policy-evaluating events (`prompt`, `stop`, `pre_bash`, `pre_edit`); tool gates
  pass `includeGit: false`, and `stop` warms the session facts cache.
- **ISSUE-020 — Harriet-specific paths and spec rules leaked into unrelated repos** —
  **Fixed 2026-10-30**: `clarify-deictic` named Harriet-only files
  (`src/llm/omlx.ts`, `use-cases/omlx-agent.ts`) in its built-in nudge text, and
  `spec-preflight` / `spec-sync` fired even in repositories without a
  `docs/specs` directory (`src/core/defaults.ts`, `src/core/facts.ts`,
  `src/core/policy.ts`, `src/core/triage.ts`). Replaced the hardcoded filenames
  with workspace-neutral wording and gated built-in spec rules on
  `specs_present: true`.
