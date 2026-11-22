# SPEC-016: Session Ledger and Facts Cache

- **ID**: SPEC-016
- **Cluster**: Persistence
- **Status**: Implemented
- **Date**: 2026-11-21
- **Source**: verified from `src/core/ledger.ts`, `src/core/facts-cache.ts`, `src/config/paths.ts`, and tests

## 1. Purpose

Specify XDG-compliant JSONL operational ledgers, session summaries/statistics, and
TTL + ledger-size validated ephemeral facts caching.

## 2. Scope

- **In scope**: XDG state/cache path resolution, append-only JSONL rows, session counters,
  `summarizeLedger`, `compileOpenState`, TTL/ledger-size cache invalidation, and `invalidateFactsCache`.
- **Out of scope**: policy matching (SPEC-015) and host serialization (SPEC-013, SPEC-017, SPEC-019).
- **Entry points**: `ledgerFilePath`, `appendRow`, `readRows`, `recordToolResult`, `owedFromLedger`,
  `compileOpenState`, `summarizeLedger`, `cachePath`, `warmFactsCache`, `readCachedFacts`,
  `collectCachedFacts`, `invalidateFactsCache`.

## 3. Data Model

- Default ledger directory resolves via `resolveStateDir()` (`$HARRIET_STATE_DIR` → `$HARRIET_HOME/ledger`
  → `$XDG_STATE_HOME/harriet/ledger` → `~/.local/state/harriet/ledger`).
- Default cache directory resolves via `resolveCacheDir()` (`$HARRIET_CACHE_DIR` →
  `$XDG_CACHE_HOME/harriet` → `<tmpdir>/harriet-<uid|username>`).
- Cache envelope: `{ version: 1, cachedAt: number, ledgerSize: number, facts: CollectedFacts }`.

## 4. Flows

1. `warmFactsCache` writes the versioned envelope recording `cachedAt` and the ledger's UTF-8 byte size.
2. `readCachedFacts` checks envelope integrity, rejects entries older than `ttlMs` (default `3000ms`),
   and rejects entries whose `ledgerSize` differs from `expectedLedgerSize`.
3. `invalidateFactsCache` deletes or clears the session cache file best-effort on `post_tool` events.
4. `summarizeLedger` aggregates daily pass vs intervention counts, injected bytes, hosts, actions, and rules.

## 5. Invariants & Business Rules

- Cache read, write, or invalidation failures never crash the host process.
- Default cache root is user-scoped (`harriet-<uid>`) rather than a bare world-shared path.
- Consecutive `failure` streaks (`sameFailureCount`) reset to `0` after any successful `tool_result` or passing `test_run`.

## 6. Operator Surface

`harriet log` and `harriet stats` read today's UTC JSONL file under the resolved state directory.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — TTL expiration:** Given a cached snapshot older than `ttlMs`, when `readCachedFacts` checks it,
  then it returns `null` and triggers live collection.
- **G2 — Ledger-size invalidation:** Given a cached snapshot with `ledgerSize: 100` and a ledger now at
  `150` bytes, when `collectCachedFacts` runs, then it misses cache and collects live facts.
- **G3 — Post-tool cache invalidation:** Given a warm session cache, when `invalidateFactsCache` runs on
  `post_tool`, then the next `prompt` collects fresh facts.
- **G4 — Daily summary:** Given mixed pass and intervention ledger rows, when `summarizeLedger` runs,
  then counts by host, action, rule, and `bytesInjected` match exact totals.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| XDG & user-scoped path resolution | `src/config/paths.ts` |
| Ledger persistence & stats | `src/core/ledger.ts` |
| Versioned TTL facts cache | `src/core/facts-cache.ts` |
| Tests | `src/core/ledger.test.ts`, `src/core/facts-cache.test.ts`, `src/config/paths.test.ts` |

## 9. Open Questions / Discrepancies

- Ledger files remain local plaintext JSONL; cryptographic signing is out of scope.

## 10. Related

- SPEC-014 configuration, SPEC-015 policy pipeline, SPEC-019 runtime.
