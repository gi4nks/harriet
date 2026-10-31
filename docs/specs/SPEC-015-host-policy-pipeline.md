# SPEC-015: Host Policy Pipeline

- **ID**: SPEC-015
- **Cluster**: Host Policy
- **Status**: Implemented
- **Date**: 2026-10-19
- **Source**: reverse-engineered from `src/core/{facts,triage,policy,defaults,orchestrator}.ts` and their tests

## 1. Purpose

Define the deterministic path that turns a host prompt or tool event into
candidate actions, bounded enforcement actions, and ledger rows. This is the
host guardrail runtime; it is separate from the embedded goal engine in
`src/orchestrator.ts`.

## 2. Scope

- **In scope**: facts available to policy, prompt triage, rule parsing and
  matching, action conflict selection, deduplication, continuation/nudge
  budgets, observe-only behavior, tool gates, and the implementation spec
  preflight reminder.
- **Out of scope**: host-specific response serialization (SPEC-013 and
  SPEC-017), policy source layering and operator commands (SPEC-014), and
  embedded goal/tool execution (SPEC-001…012).
- **Entry points**: `collectTurnFacts`, `classify`/`classifyOpen`, `parseRules`,
  `evaluate`/`evaluateTool`, `runTurn`, and `runTool`.

## 3. Data Model

- `TurnFacts` is the normalized fact set consumed by prompt rules
  (`src/core/triage.ts:18-40`). Unknown or unavailable values may be `null`.
- `ClassificationResult` contains intent, risk, band, confidence, and facts
  (`src/core/triage.ts:44-50`). Bands are `PASS`, `NUDGE`, `REQUIRE`, `GATE`.
- A `Rule` has an ID, optional enabled flag, condition map, and effect
  (`src/core/policy.ts:27-79`). Supported action kinds are enumerated at
  `src/core/policy.ts:8-25`.
- Prompt actions default to session deduplication. A rule may set
  `dedupe_scope: none` to emit on every matching event
  (`src/core/policy.ts:51-60,365-380`).
- `Action` contains a rule ID, kind, dedupe key, budget, content/rewrite data,
  and declared host strengths (`src/core/policy.ts:69-80`).
- `TurnOutcome` distinguishes enforceable `actions` from `observedActions`
  (`src/core/orchestrator.ts:29-40`).

## 4. Flows

### 4.1 Prompt event

1. The adapter supplies the prompt and available facts.
2. `classifyOpen` normalizes prompt-derived values and applies deterministic
   intent/band heuristics (`src/core/triage.ts:115-187`).
3. `evaluate` filters prompt rules, matches conditions, selects by action
   category/priority, and builds action values (`src/core/policy.ts:258-405`).
4. `runTurn` caps stop continuations (default one) and nudge/context text
   (default 500 UTF-8 bytes of the exact adapter fallback text), then separates observed from enforceable actions
   (`src/core/orchestrator.ts:63-114`).
5. The run records selected actions, or a `pass` row when none were selected.

### 4.2 Tool event

1. The adapter supplies tool name, arguments, permission mode, and available
   loop/verification facts.
2. `evaluateTool` matches only rules with tool or argument conditions.
3. A matching `gate_deny` is suppressed when `permission_mode` is exactly
   `bypassPermissions`; other policy actions follow normal selection
   (`src/core/policy.ts:408-415`).
4. `runTool` records candidate outcomes and returns no enforceable actions in
   observe-only mode (`src/core/orchestrator.ts:134-172`).

### 4.3 Fact collection and uncertainty

`collectTurnFacts` reads Git status/diff and optional session ledger history.
Git reads have a one-second timeout. When Git or ledger data is unavailable,
dependent facts remain unknown instead of being treated as a match
(`src/core/facts.ts:155-241`). The collector uses injectable I/O for tests.

## 5. Invariants & Business Rules

- Conditions within a rule are conjunctive; supported `|` values are
  alternatives for selected string conditions.
- Invalid regex input for tool argument matching falls back to substring
  matching; the policy parser accepts Harriet's limited rule syntax, not full
  YAML (`src/core/policy.ts:100-185`, `src/core/policy.ts:294-344`).
- Prompt actions are deduplicated by rule and session; tool actions include
  turn identity in their dedupe key (`src/core/policy.ts:350-405`).
- Conflicting blocking actions in a category use the defined priority order;
  prompt and `log_only` actions can coexist (`src/core/policy.ts:143-165`,
  `src/core/policy.ts:346-371`).
- Default low-confidence `NUDGE` classifications fail open; the current
  `runTurn` calls `classifyOpen` without a stage-two classifier
  (`src/core/triage.ts:170-187`, `src/core/orchestrator.ts:63-66`).
- Observe-only records candidate actions but returns no enforceable actions.
- `spec-preflight` matches recognized `fix`, `implement`, and `add` prompt intents when `specs_present` is `true` (for example, when `docs/specs` exists in the workspace) and injects a reminder before source edits. It is heuristic and does not verify that the spec was read or selected correctly (`src/core/defaults.ts:14-17`). Built-in `spec-sync` similarly requires `specs_present: true` so repositories without `docs/specs` are not blocked.
- Built-in `clarify-deictic` nudge text uses workspace-neutral wording without repository-specific file paths (`src/core/defaults.ts:5-7`).
- Host strength declarations do not guarantee that a host will honor a
  response. Adapters own that translation.

## 6. Operator Surface

No Harriet UI. Hosts receive adapter responses; operators inspect rules and
ledger records through the CLI commands specified in SPEC-014.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Unknown Git facts fail open:** Given Git status collection fails,
  when a rule requires touched-path facts, then those facts are unknown and the
  rule does not match.
- **G2 — Specific gate matches:** Given a tool rule with a matching tool and
  argument expression, when `evaluateTool` receives matching facts, then it
  returns the corresponding action.
- **G3 — Tool category conflict:** Given matching deny and rewrite actions in
  the same category, when rules are evaluated, then the higher-priority deny
  action is selected.
- **G4 — Observe-only prompt:** Given a matching prompt rule and observe-only
  mode, when `runTurn` executes, then `observedActions` contains the candidate
  while `actions` is empty and a ledger row is produced.
- **G5 — Nudge byte budget:** Given a candidate nudge whose UTF-8 encoded
  adapter text would exceed the configured byte budget, when `runTurn` executes,
  then that action is not enforceable and its ledger byte count uses the same
  encoded text length.
- **G6 — Permission bypass behavior:** Given `permission_mode` equal to
  `bypassPermissions` and a matching `gate_deny`, when `evaluateTool` runs,
  then that deny action is filtered from the result.
- **G7 — Spec preflight on every matching request in spec-enabled repos:** Given
  `specsPresent: true` and a prompt classified as `fix`, `implement`, or `add`,
  when it is evaluated, then `spec-preflight` injects its review instruction
  even if the same session emitted it before; when `specsPresent` is `false` or
  unknown, neither `spec-preflight` nor `spec-sync` matches.
- **G8 — Italian implementation intent:** Given a prompt using a recognized
  Italian fix, implementation, or add verb, when it is classified, then it
  maps to the corresponding intent and can trigger `spec-preflight` when
  `specsPresent` is `true`.
- **G9 — Workspace-neutral deictic clarification:** Given a short deictic prompt
  with no recent antecedent, when `clarify-deictic` matches, then its nudge text
  asks one targeted question without hardcoded Harriet-only file paths.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| Prompt facts and classification | `src/core/triage.ts`, `src/core/facts.ts` |
| Rule format, matching, action selection, and linting | `src/core/policy.ts`, `src/core/defaults.ts`, `src/core/lint.ts` |
| Prompt/tool orchestration and budgets | `src/core/orchestrator.ts` |
| Regression tests | `src/core/{facts,triage,policy,defaults,orchestrator}.test.ts` |

## 9. Open Questions / Discrepancies

- `classifyOpen` exposes an optional asynchronous stage-two classifier helper,
  but the host `runTurn` path does not wire it in. No stage-two model call is
  part of this policy path today.
- `nudgeBytes` counts UTF-8 bytes of the adapter's emitted body: inline `text`
  when present, otherwise the `textRef` fallback. It does not load referenced
  files; adapters pass the reference as a string.
- The policy checks `bypassPermissions` only for `gate_deny`; validate whether
  this exception is appropriate for all supported hosts before changing it.

## 10. Related

- SPEC-013 Codex hook response protocol.
- SPEC-014 rule source configuration and CLI inspection.
- SPEC-016 ledger and facts-cache behavior.
- SPEC-017 Pi and OpenCode adapter behavior.
