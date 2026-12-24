# ADR 0004: Append-Only JSONL Ledger with Pruning and Fact TTL Cache

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet derives facts (session activity, continuation counts, file touch history) and enforces budgets (`max_continuations`, `nudge_budget_bytes`, TTL-scoped facts) from its ledger (`src/core/ledger.rs`, `src/core/facts.rs`). The ledger is the audit trail of decisions and must be trustworthy: a corrupted, reordered, or retroactively edited ledger would undermine every budget and fact derived from it. At the same time, an unbounded ledger grows without limit, and re-parsing all facts on every hook invocation would add latency to a hot path that must stay fast (ADR 0001).

## Decision

1. **Append-only JSONL, daily-sharded**: the ledger is a directory of newline-delimited JSON files named `day-<unix_secs/86400>.jsonl`, where the shard number is the current Unix epoch day (`unix_secs / 86_400`, computed by `ledger_file_path(base_dir)`). Records are only ever appended (`append_row`), never mutated or reordered in place. This gives simple auditing, cheap sequential scans, and natural time-bounded files.
2. **Pruning**: `prune_ledger(base_dir, keep_days)` removes whole day files whose day number is older than `today - keep_days` (cutoff computed with saturating subtraction), returning the number of removed files. Pruning is the only way records leave the ledger; nothing overwrites or rewrites history implicitly.
3. **Aggregation and tolerant reads**: `read_all_rows(base_dir)` reads every `*.jsonl` file in the ledger directory in sorted order and concatenates the parsed records, so consumers see a single chronological view across day shards. `read_rows` and `read_recent_rows` skip blank lines and silently ignore lines that fail JSON deserialization (e.g. a torn trailing line from a crash), rather than aborting the scan; `read_recent_rows` scans shards newest-to-oldest with an explicit row cap.
4. **Record fields**: `LedgerRecord` carries `schema_version` (optional on older rows, defaulting to `1` on deserialization and always written as `1` on new rows), `ts` (Unix epoch seconds as a decimal string from `now_iso_utc`, not an ISO-8601 timestamp), `host`, `session`, `event`, optional `rule_id`, `band`, `action`, `bytes_injected` (context bytes injected for the event), optional `outcome`, optional `signature` (decision signature for dedup/audit), optional `tool`, and `observed_only` (`#[serde(default)]`, false; true for observe-mode rule matches).
5. **Fact TTL cache**: derived Git facts carry a TTL (`limits.factsCacheTtlMs`, default 3000 ms) and are cached across hook invocations as per-cwd `facts-<sha256-prefix>.json` files in the cache directory (`cache_file_path` in `src/core/facts.rs`), storing `ts_ms` and `ledger_len` alongside the facts and invalidated by TTL expiry, ledger-length change, and explicit `invalidate_facts_cache` calls.

## Consequences

- The ledger is tamper-evident enough for audit and easy to inspect with standard tools (`jq`, `tail`).
- Crash recovery is tolerant: malformed or blank lines are skipped on read and appends simply continue; a partial trailing line can still be truncated manually if desired.
- Hook latency stays low because facts are served from the TTL cache within its window; correctness is bounded by the TTL.
- Disk growth is bounded by pruning; `harriet stats` / `harriet log` expose ledger state so users can see what is retained.
- Any future change to record format must be backward-compatible or versioned, since old entries remain readable until pruned.
