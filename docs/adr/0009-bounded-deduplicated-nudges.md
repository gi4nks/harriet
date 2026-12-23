# ADR 0009: Bounded, Deduplicated Nudges

Status: Accepted
Date: 2026-12-23

## Context
Nudges (`InjectNudge` / `InjectContext`) are injected into the agent's context on every hook event. Without bounds, a chatty rule set could flood the context window, repeat the same advice turn after turn, or drive an infinite continuation loop via `StopVeto`. Enforcement noise also degrades signal: if every nudge looks identical, the agent (and the human reading the ledger) cannot tell whether anything new happened. Nudges must therefore be deduplicated per underlying fact, budgeted in bytes, capped in count, and fully recorded for audit.

## Decision

1. **Per-fact dedup by signature**: `nudge_facts_signature(facts)` in `src/core/policy.rs` builds a deterministic key from the facts that made a rule fire (`edits_since_test`, `same_failure_count`, `verification_missing`, `completion_claim`, `source_touched`, `tests_untouched`, `specs_untouched`, `changelog_untouched`). `already_nudged_for_facts` suppresses a nudge when a prior ledger row for the same session and rule carries the same signature; a changed signature (e.g. edits pushing `edits_since_test` into the next bucket) allows a new nudge. Rules without a signature (pre-fix ledgers) never suppress.
2. **Opt-in scopes**: `dedupe_scope: "session"` restores legacy session-wide dedup (one nudge per rule per session); `dedupe_scope: "none"` disables dedup entirely. The default is per-fact signature dedup.
3. **Byte budget with UTF-8-safe truncation**: `limits.nudge_budget_bytes` (default 500, `src/config/schema.rs`) caps total nudge bytes per decision. A message exceeding the remaining budget is truncated on a UTF-8 character boundary (walking back from the cut point); if the budget is already partially used, an oversized message is skipped rather than truncated. A zero budget disables nudges.
4. **Stop-veto cap**: `StopVeto` actions are counted per session from the ledger; once `prior_stop_vetos >= limits.max_continuations` (default 1), further `StopVeto` rules are skipped, bounding continuation loops.
5. **Audit recording**: every nudge ledger row records `bytes_injected` and the `signature` that produced it (`src/core/ledger.rs`), so dedup decisions are reproducible and budgets are auditable after the fact.

## Consequences
Positive:
- Nudge volume is bounded in bytes and count; the context window cannot be flooded by enforcement.
- Dedup is fact-based: repeats within the same fact bucket are silent, but genuinely new facts still produce a nudge.
- UTF-8-safe truncation guarantees injected messages never break multi-byte characters.
- Ledger fields make every suppression and budget decision explainable and replayable.

Negative / trade-offs:
- The signature covers a fixed set of facts; rules keyed on other dimensions (e.g. tool, arg pattern) dedup on the same coarse signature.
- Truncation can cut a message mid-sentence when the budget is tight (intentional: bounded context wins over prose quality).
- Legacy `session`-scope rules may suppress nudges that per-fact dedup would have allowed; they must opt in explicitly.

## Scope / Files
- `src/core/policy.rs` — `nudge_facts_signature`, `already_nudged_for_facts`, budget/truncation and stop-veto cap logic in `evaluate_rules`.
- `src/core/ledger.rs` — `LedgerRecord.bytes_injected` / `LedgerRecord.signature` fields backing dedup and audit.
- `src/config/schema.rs` — `HarrietLimitsConfig.nudge_budget_bytes`, `max_continuations` defaults.