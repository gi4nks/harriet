# ADR 0007: Declarative Rule Testing via .harriet-tests.yaml

Status: Accepted
Date: 2026-12-23

## Context
Harriet's policy behavior is driven by declarative rules evaluated by `evaluate_rules`, which combines tool/argument facts, prompt triage, and configuration limits to produce a `PolicyDecision` (block/nudge/pass, matched rule ids, optional argument rewrites). Previously the only way to validate rule behavior was hand-written Rust unit tests, which are slow to write, hard for non-Rust contributors to author, and require recompilation for every scenario change. Rule regressions (wrong band, missing rule match, incorrect rewrite) were therefore caught late and only by maintainers.

## Decision
Policy rule behavior is asserted through declarative test suites (YAML or JSON, e.g. `.harriet-tests.yaml`) executed by `src/core/rule_test.rs`:

- `RuleTestCase` / `RuleTestSuite` deserialize a case with `name`, `event`, `tool`, `args`, `prompt`, `same_failure_count`, `edits_since_test`, `bypass_permissions`, and expectations `expect_band`, `expect_rule`, `expect_rewrite`.
- `load_test_suite(path)` reads the suite file and dispatches on extension (JSON vs YAML) via `serde_json` / `serde_yaml`.
- `run_test_suite(loaded, suite)` reuses the production pipeline rather than duplicating logic: it calls `triage_prompt` to derive prompt tokens/deixis/intent/completion facts, builds `TurnFacts`, invokes the same `evaluate_rules` used at runtime, and compares the resulting band, matched rule id, and rewritten args against the case expectations, producing `CaseOutcome` records with pass/fail details.
- The `harriet test` CLI command loads the suite and reports outcomes, so rule authors can add or adjust scenarios by editing data files only — no Rust changes or rebuilds required for new cases.

## Consequences
Positive:
- Rule behavior becomes executable documentation; scenarios are readable data that contributors can add without Rust knowledge.
- Tests exercise the exact production evaluation path (`triage_prompt` + `evaluate_rules`), so passing suites give high confidence and regressions surface immediately.
- Fast iteration: editing a YAML/JSON case is cheaper than writing and compiling a Rust test.

Negative / trade-offs:
- The suite format is coupled to the `TurnFacts`/`RuleTestCase` schema; fact-field changes require updating both the struct and any affected suites.
- Declarative cases can only assert what `CaseOutcome` checks (band, rule match, rewrite); more exotic assertions still need Rust tests.
- Suites must be kept in sync with rule files, or stale expectations will fail (intentionally, to catch drift).

## Scope / Files
- `src/core/rule_test.rs` — `RuleTestCase`, `RuleTestSuite`, `load_test_suite`, `run_test_suite`, `CaseOutcome`.
- `src/core/policy.rs` — `evaluate_rules` (reused as the evaluation engine under test).
- `src/core/triage.rs` — `triage_prompt`, `TurnFacts` (reused to derive prompt facts).
- CLI `harriet test` command — entry point that loads and runs suites.
- `.harriet-tests.yaml` (or `.json`) — declarative suite files.