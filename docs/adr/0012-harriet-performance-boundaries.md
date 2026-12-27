# ADR 0012: Deliberate Performance and Consistency Boundaries

Status: Accepted
Date: 2026-12-24

## Context

Harriet runs synchronously as a hook on every agent event, so evaluation latency and memory must stay bounded even after long sessions or across many repositories. At the same time, policy decisions must remain deterministic and auditable (ADR 0001, ADR 0004). Several boundaries are intentional engineering trade-offs rather than omissions:

- The append-only JSONL ledger grows without a hard write cap; reading the whole history on every event would make hook latency linear in session age.
- Git fact collection (`git status --porcelain`, `git diff --numstat HEAD`) shells out to git, whose cost grows with repository size, while a hook must never stall the host.
- Rule patterns (`path_glob`, `arg_regex`, `gate_rewrite`'s `rewrite_pattern`) are compiled from user configuration on every evaluation if not cached.
- Host hook protocols vary in how much of a tool call they allow a hook to rewrite; emitting an arbitrary `updatedInput` object would be unsafe and host-specific.

Documenting these boundaries makes them explicit configuration and testing surfaces instead of implicit behavior.

## Decision

1. **Bounded per-event ledger scan with configurable auto-prune**: `process_event` in `src/runtime/host_runtime.rs` calls `read_recent_rows(&state_dir, limits.ledger_scan_max_rows)` (default `5000`) instead of `read_all_rows`. `read_recent_rows` in `src/core/ledger.rs` sorts `day-<unix_secs/86400>.jsonl` shards newest-first, reads lines in reverse, skips blank/malformed lines, and stops once `max_rows` rows are collected, returning them in chronological order. Setting `ledger_scan_max_rows: 0` yields no rows. When `limits.auto_prune_days > 0` (default `0`, disabled), `prune_ledger` deletes whole day shards older than `today - auto_prune_days` before the scan; pruning failures are ignored so hooks stay fail-open. CLI summary/report commands still use `read_all_rows`.
2. **Cache-before-Git-forks under TTL and ledger-length invalidation**: `collect_facts` in `src/core/facts.rs` calls `load_or_collect_git_facts`, which checks the per-cwd cache file (`facts-<6 hex>.json`, SHA-256 of cwd for the filename) holding `{ts_ms, ledger_len, touched_files, diff_lines}` *before* spawning any Git subprocesses. A cached entry is reused only when `ledger_len` equals the current ledger row count and `now_ms - ts_ms <= limits.facts_cache_ttl_ms` (default `3000`); on a miss, bounded Git subprocesses collect fresh facts and the entry is written to the cache file. `PostToolUse`/`PostBash`/`PostEdit` events call `invalidate_facts_cache` in `process_event` to remove the entry immediately after a tool modifies state. Git subprocesses are bounded by `limits.git_timeout_ms` (default `1000`); on timeout or failure they degrade to empty facts rather than blocking the hook.
3. **Bounded per-thread LRU regex cache**: `cached_regex` in `src/core/facts.rs` maintains a thread-local `RegexCache` (`HashMap<String, Arc<Regex>>` plus a least- to most-recently-used `VecDeque<String>`, `MAX_REGEX_CACHE_ENTRIES = 512`) keyed by pattern string, used by `match_glob`, condition evaluation, and `gate_rewrite` in `src/core/policy.rs`. Hits move the key to the MRU end; on insertion at capacity only the least-recently-used key is evicted and its `Arc<Regex>` dropped. Invalid patterns are never cached, and there is no wholesale `clear()` that would cause a recompilation storm. This keeps both recompilation and memory bounded.
4. **`gate_rewrite` `updatedInput` limited to `command`**: `evaluate_rules` computes `rewritten_args` via `cached_regex(rewrite_pattern).replace_all(facts.args, rewrite_replace)`, operating on the normalized command string only. In `serialize_host_decision` (`src/adapters/mod.rs`), `GateRewrite` emits `hookSpecificOutput.updatedInput` as `{ "command": rewritten }` plus `additionalContext` with the rule message; no other input fields are rewritten. `harriet eval` exposes the rewritten string as `rewrittenArgs` on the canonical action.

## Consequences

- Per-event ledger work is capped by `ledger_scan_max_rows`, so dedup, stop-veto counts, nudge budgets, and open-state restoration see a bounded recent window rather than full history; older rows remain on disk unless `auto_prune_days` is enabled.
- Git facts are eventually consistent within `facts_cache_ttl_ms` when the ledger length is unchanged; checking the cache before forking Git avoids subprocess cost on hits, while `PostToolUse` invalidation and ledger-growth invalidation bound staleness for agent edits and hook outcomes.
- Regex compilation happens at most once per pattern per thread while it stays within the 512-entry LRU; on overflow only the least-recently-used entry is evicted and its `Arc<Regex>` dropped, so active patterns remain compiled with no wholesale recompilation storm.
- Rewrites can only change the shell command string, which keeps host payload translation narrow and auditable; rules needing to alter other tool-input fields must use `gate_deny` instead.
- All four boundaries are configurable or tested (`limits` defaults in `src/config/schema.rs`, cache-reuse tests in `src/core/policy.rs` and `src/core/facts.rs`, `read_recent_rows` behavior in `src/core/ledger.rs`), with no LLM or network calls introduced (ADR 0001).

## Scope / Files
- `src/config/schema.rs` — `HarrietLimitsConfig` defaults for `ledger_scan_max_rows`, `auto_prune_days`, `facts_cache_ttl_ms`, `git_timeout_ms`.
- `src/core/ledger.rs` — `read_recent_rows`, `prune_ledger`, `read_all_rows`.
- `src/core/facts.rs` — `CachedGitFacts`, `load_or_collect_git_facts` (cache check before Git forks), cache validation/invalidation, `cached_regex` with bounded thread-local LRU eviction, bounded `run_git_bounded`, `normalize_glob_input`.
- `src/core/policy.rs` — cached regex use in conditions and `gate_rewrite`.
- `src/runtime/host_runtime.rs` — `process_event` auto-prune, bounded scan, and `PostToolUse` cache invalidation.
- `src/adapters/mod.rs` — `GateRewrite` `updatedInput: { "command": ... }` serialization.
- `CONTEXT.md` — ADR index entry.
