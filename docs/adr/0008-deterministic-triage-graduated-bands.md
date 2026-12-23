# ADR 0008: Deterministic Prompt Triage and Graduated Response Bands

Status: Accepted
Date: 2026-12-23

## Context
Harriet must decide, on every hook event, how strongly to react to an agent turn: silently pass, inject a short nudge, or block. This decision must be deterministic and explainable (ADR 0001): the same facts must always produce the same band, with no model calls or hidden state. Prompt quality also matters — short prompts with deictic references ("fix this") and unverified completion claims ("done") are the failure modes most likely to produce runaway or incorrect agent behavior. Finally, session context is lost across host restarts or compaction, so enforcement history must survive into new sessions.

## Decision

1. **Deterministic prompt triage**: `triage_prompt(prompt, locales)` in `src/core/triage.rs` derives prompt facts with pure string logic — token count (whitespace split), deictic detection against fixed EN/IT word lists (`DEICTIC_EN`, `DEICTIC_IT`, locale-gated), intent classification (`fix` / `implement` / `refactor` / `general` via keyword matching), and completion-claim detection (EN/IT keywords like "done", "fatto"). The result is folded into `TurnFacts` alongside tool/argument facts, Git-derived facts, and ledger-derived counters (`same_failure_count`, `edits_since_test`, etc.).
2. **Graduated response bands**: `Band::Pass | Band::Nudge | Band::Block` (`src/core/triage.rs`) is the graduated enforcement scale. `evaluate_rules` in `src/core/policy.rs` evaluates enabled rules against `TurnFacts` and the ledger, escalating to the highest band any matched rule demands. Nudges are budgeted (`nudge_budget_bytes`) and deduplicated per fact-signature (`nudge_facts_signature`), and `StopVeto` actions are capped by `max_continuations`, so repeated nudging cannot become an infinite loop. `Observe` mode downgrades the band to `Pass` while still recording decisions (`observed_only`).
3. **Open-state restoration**: on `SessionStart` / `PostCompact` events, `process_event` in `src/runtime/host_runtime.rs` calls `compile_open_state(rows, session, max_chars)` (`src/core/ledger.rs`), which walks the session's ledger rows in reverse, collects up to 10 recent block/nudge entries, and truncates to `limits.open_state_max_chars`. The result is injected as an `InjectContext` action (`rule_id: open-state-restore`, band `Nudge`), so a fresh or compacted session immediately sees its unresolved enforcement history.

## Consequences
Positive:
- Fully deterministic, offline decisions: identical facts always yield identical bands, and every decision is explainable via `explain_rule`.
- Graduated bands avoid over-reacting: routine turns pass, minor drift nudges, only safety violations and loops block.
- Budgets and caps (nudge bytes, max continuations, dedup signatures) bound the cost and noise of enforcement.
- Open-state restoration makes enforcement persistent across host sessions and compaction, closing the "fresh session forgets" gap.

Negative / trade-offs:
- Keyword-based triage is coarse: prompts without listed keywords classify as `general` and deictics outside the fixed lists are missed.
- The deictic/intent/completion word lists must be maintained per locale; adding a language requires code changes.
- `compile_open_state` is capped at 10 entries and `open_state_max_chars`, so very long histories are only partially restored (intentionally, to bound injected context).

## Scope / Files
- `src/core/triage.rs` — `Band`, `TurnFacts`, `triage_prompt`, deictic word lists.
- `src/core/policy.rs` — `evaluate_rules`, `nudge_facts_signature`, `explain_rule`.
- `src/runtime/host_runtime.rs` — `process_event` open-state restoration on `SessionStart`/`PostCompact`.
- `src/core/ledger.rs` — `compile_open_state`, ledger rows backing enforcement history.