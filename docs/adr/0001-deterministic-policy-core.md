# ADR 0001: Deterministic Policy Core — Zero LLM/Network in Eval, Triage, and Facts

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet acts as policy guardrails for coding agents: "The model may propose. Harriet decides." Policy evaluation, triage, and fact derivation are the components that produce allow/deny decisions, classify tool activity, and gather evidence (git state, ledger facts). If any of these made LLM or network calls, decisions would become non-deterministic, slow, and dependent on external availability — undermining the core value proposition of deterministic guardrails and auditability.

## Decision

Policy evaluation (`core/policy.rs`), triage (`core/triage.rs`), fact collection (`core/facts.rs`), and the CLI hooks that serve them make **zero LLM and zero network calls**. All decision logic is pure computation over local inputs: rule files, ledger state, git output, and stdin event payloads.

## Consequences

- Decisions are fully reproducible and explainable (`harriet explain`, `explain_rule`).
- Hooks are fast and available offline; no API keys or provider outages affect policy enforcement.
- Hooks fail open on stdout (`{}`, exit 0) with diagnostics on stderr, keeping the agent unblocked while surfacing issues.
- Any future feature requiring model judgment must live outside the policy core (e.g., an optional advisory layer), preserving the invariant for the decision path.
