# ADR 0004: Append-Only JSONL Ledger with Pruning and Fact TTL Cache

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet derives facts (session activity, continuation counts, file touch history) and enforces budgets (`max_continuations`, `nudge_budget_bytes`, TTL-scoped facts) from its ledger (`src/core/ledger.rs`, `src/core/facts.rs`). The ledger is the audit trail of decisions and must be trustworthy: a corrupted, reordered, or retroactively edited ledger would undermine every budget and fact derived from it. At the same time, an unbounded ledger grows without limit, and re-parsing all facts on every hook invocation would add latency to a hot path that must stay fast (ADR 0001).

## Decision

1. **Append-only JSONL**: the ledger is a newline-delimited JSON file. Records are only ever appended, never mutated or reordered in place. This gives crash-safety (a torn last line is trivially truncated), simple auditing, and cheap sequential scans.
2. **Pruning**: `prune_ledger` removes records older than the retention window as an explicit, bounded maintenance operation. Pruning is the only way records leave the file; nothing overwrites or rewrites history implicitly.
3. **Fact TTL cache**: derived facts carry a TTL and are cached across hook invocations. Facts whose TTL has expired are recomputed from the ledger/git rather than trusted; ledger facts are also honored as a source. Facts are cached as per-cwd `facts-<sha256>.json` files in the cache directory, invalidated by TTL expiry, ledger-length change, and `PostToolUse` events.

## Consequences

- The ledger is tamper-evident enough for audit and easy to inspect with standard tools (`jq`, `tail`).
- Crash recovery is trivial: truncate a partial trailing line and continue appending.
- Hook latency stays low because facts are served from the TTL cache within its window; correctness is bounded by the TTL.
- Disk growth is bounded by pruning; `harriet stats` / `harriet log` expose ledger state so users can see what is retained.
- Any future change to record format must be backward-compatible or versioned, since old entries remain readable until pruned.
