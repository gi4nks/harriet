# SPEC-ISSUES — Harriet cross-cutting findings

Discrepancies, dead code, and open questions found while reverse-engineering
the harness baseline (2026-08-08). Each entry cites `path:line` evidence.
Status: Open → assigned SPEC / fixed.

The host policy pipeline, session persistence, and Pi/OpenCode adapter
contracts were previously implemented but had no owning feature specs. Those
coverage gaps are now documented in SPEC-015, SPEC-016, and SPEC-017; this is
specification coverage, not a claim that the underlying code changed.

## Orchestrator

- **ISSUE-001 — LlmProposal parsed inside parse.ts but typed in orchestrator.ts**
  — `parseProposal` returns `LlmProposal` imported from `../orchestrator.js`
  (src/llm/parse.ts:1) while the orchestrator imports the same union from its
  own module; the type lives in the orchestrator, not with the parser. Circular
  but harmless. → cleanup candidate.
- **ISSUE-002 — Trace `LLM_PROPOSAL` token accounting** — partially fixed 2026-09-19: actual latency is now recorded;
  Input/output token counts remain `0` because `LlmInterface` does not expose usage
  metadata yet. Pricing and token accounting remain follow-up work.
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
- **ISSUE-005 — Nominal cost accounting** — `spendTurn`/`spendToolCall` decrement
  `estimatedCostRemaining` by exactly 1 unit each (src/recovery/budgets.ts:30-40);
  there is no real pricing model. Documented in code; acceptable for now.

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

- **ISSUE-009 — oMLX adapter streaming** — **Partially fixed 2026-09-19**:
  per-request timeout and caller `AbortSignal` are now enforced; the adapter still
  uses non-streaming JSON responses. Streaming remains a follow-up.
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

- **ISSUE-016 — Nudge budget is counted as string length, not bytes** — Open:
  `DEFAULT_NUDGE_BUDGET` and the `nudgeBytes` option are described as byte
  limits, but `runTurn` adds JavaScript string `.length` values. UTF-8 text
  containing non-ASCII characters can therefore exceed the intended byte
  limit while remaining under the recorded count (`src/core/orchestrator.ts:7-8,87-90`).
  The user-visible impact and whether to change the public option name or
  counting semantics should be decided before implementation.

## Issue-to-spec map

| Issue | Spec (fix target) | Status |
|---|---|---|
| 001 | — (cleanup) | Open |
| 002 | — (pricing model) | Open |
| 003 | SPEC-008 | ✅ Fixed 2026-08-08 |
| 004 | SPEC-008 | ✅ Fixed 2026-09-19 (signal + deadline; generic transports must honor signal) |
| 005 | SPEC-004 | Open (by design, nominal) |
| 006 | SPEC-007 | ✅ Fixed 2026-09-19 |
| 007 | SPEC-007 | ✅ Fixed 2026-09-19 |
| 008 | SPEC-010 | ✅ Fixed 2026-09-19 |
| 009 | SPEC-012 | ⚠️ Partial: timeout/abort fixed; streaming open |
| 010 | — (Codex host protocol) | ✅ Fixed 2026-09-28 |
| 011 | — (Codex verification ledger) | ✅ Fixed 2026-10-11 |
| 012 | SPEC-013 | ✅ Fixed 2026-10-10 |
| 013 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 014 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 015 | SPEC-014 | ✅ Fixed 2026-10-19 |
| 016 | SPEC-015 | Open — budget units |
