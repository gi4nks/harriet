# SPEC-016: Session Ledger and Facts Cache

- **ID**: SPEC-016
- **Cluster**: Persistence / Host Policy
- **Status**: Implemented
- **Date**: 2026-10-19
- **Source**: reverse-engineered from `src/core/ledger.ts`, `src/core/facts-cache.ts`, `src/core/facts.ts`, and their tests

## 1. Purpose

Specify the local operational records and short-lived fact cache used by host
adapters to remember selected outcomes across separate events. Neither store
is a security boundary or an authoritative source of truth.

## 2. Scope

- **In scope**: date-sharded JSONL paths, append/read behavior, tool outcomes,
  verification debt and open-state summaries, session filtering, and ephemeral
  fact-cache fallback.
- **Out of scope**: policy evaluation (SPEC-015), Codex/Pi/OpenCode event
  mapping (SPEC-013 and SPEC-017), and the embedded engine's in-memory
  `EventLog` (SPEC-001).
- **Entry points**: `ledgerFilePath`, `appendRow`, `readRows`,
  `recordToolResult`, `getOutcomeClosure`, `owedFromLedger`, `compileOpenState`,
  `cachePath`, and `collectCachedFacts`.

## 3. Data Model

- A `LedgerRecord` contains timestamp, host, session, event, band, action, and
  optional rule/tool/outcome/signature fields (`src/core/ledger.ts:6-18`).
- Ledger files use UTC `YYYY-MM-DD.jsonl` names beneath
  `~/.harriet/ledger/` by default (`src/core/ledger.ts:34-41`).
- Cache facts are serialized as JSON under
  `/tmp/harriet/<session>/facts.json` by default
  (`src/core/facts-cache.ts:19-20`).

## 4. Flows

### 4.1 Append and read

1. `appendRow` creates the parent directory if needed and appends one JSON
   object plus a newline (`src/core/ledger.ts:49-53`).
2. `readRows` returns no rows for a missing file and skips empty lines,
   malformed JSON, and records that do not meet its minimal shape check
   (`src/core/ledger.ts:55-70`).
3. Consumers filter rows by session before deriving session facts or open
   state.

### 4.2 Tool and verification state

`recordToolResult` writes a `tool_result` row for success and a `failure` row
for failure. Successful recognized test commands may create a separate
`test_run` row in the Codex adapter (see SPEC-013). `trailingSameFailures`
counts consecutive trailing `failure` rows with the same signature and resets to
`0` whenever a `tool_result` or passing `test_run` is recorded after an earlier
failure. Tool-gate checks may call `collectTurnFacts` with `includeGit: false`
to derive ledger counters without spawning Git subprocesses; Codex `stop` checks
collect full Git and ledger facts and warm `/tmp/harriet/<session>/facts.json`
for the subsequent prompt. `getOutcomeClosure`
classifies selected unresolved `stop_veto` rows; the default classifier only
resolves rules whose IDs contain `spec`. `compileOpenState` creates a bounded
summary from matching session rows (`src/core/ledger.ts:72-170`).

### 4.3 Cache read-through

1. `collectCachedFacts` tries `readCachedFacts` if a cache path was supplied.
2. Valid cached data returns with `fromCache: true`.
3. Missing, malformed, or unreadable cache data triggers live fact collection.
4. Fresh facts are written best-effort; write failures are swallowed
   (`src/core/facts-cache.ts:23-61`).

## 5. Invariants & Business Rules

- Ledger rows are append-only through the provided API; the underlying local
  file is not protected against manual edits/deletion.
- Session-derived facts filter ledger rows by session ID. They are not
  automatically merged across sessions.
- Malformed JSON lines are ignored instead of failing the entire ledger read.
- Cache read/write failure does not crash the caller; a cache miss falls back
  to live collection where `collectCachedFacts` is used.
- The cache has no expiration or integrity check in the current implementation.
- `compileOpenState` is a bounded text summary, not a full recovery journal.
  Its current derived “owed” data is heuristic and should not be treated as
  proof that a task remains unresolved.
- Production data paths must never be used by tests; tests inject I/O and
  temporary paths.

## 6. Operator Surface

`harriet log` displays up to 15 latest non-pass entries from today's ledger.
The raw files may contain private session IDs and operational metadata.

## 7. Acceptance Criteria (Given/When/Then)

- **G1 — Append creates parent:** Given a missing parent directory, when
  `appendRow` writes a record, then the directory is created and one JSONL row
  is appended.
- **G2 — Malformed line isolation:** Given a file containing valid and invalid
  JSON lines, when `readRows` reads it, then it returns the valid records and
  skips the malformed line.
- **G3 — Session isolation:** Given records for two sessions, when
  `compileOpenState` is called for one session, then its summary includes no
  data derived from the other session.
- **G4 — Cache miss fallback:** Given no cache file, when
  `collectCachedFacts` runs with a cache path, then live collection runs and
  the result reports `fromCache: false`.
- **G5 — Invalid cache fallback:** Given malformed or structurally invalid
  cache JSON, when cache collection runs, then live collection is used without
  throwing.
- **G6 — Cache write failure:** Given an I/O error while writing fresh facts,
  when collection finishes, then the caller still receives the live facts.
- **G7 — Bounded open-state text:** Given a summary longer than the configured
  limit, when `compileOpenState` runs, then it truncates the output and adds an
  ellipsis.
- **G8 — Intervening success resets failure streak:** Given two identical
  `failure` rows followed by a `tool_result` (or passing `test_run`) and one
  later `failure` row with the same signature, when `collectTurnFacts` computes
  `sameFailureCount`, then the count is `1` rather than `3`.
- **G9 — Ledger-only collection skips Git:** Given `includeGit: false`, when
  `collectTurnFacts` runs, then no Git command is executed and ledger counters
  (`sameFailureCount`, `editsSinceTest`) are still computed.

## 8. Key Implementation Map

| Concern | File(s) |
|---|---|
| JSONL storage and session summaries | `src/core/ledger.ts` |
| Cache serialization and read-through | `src/core/facts-cache.ts` |
| Git and ledger fact derivation | `src/core/facts.ts` |
| Regression tests | `src/core/{ledger,facts-cache,facts}.test.ts` |
| Codex test-run recording | `src/adapters/codex.ts`, `src/adapters/codex.test.ts` |

## 9. Open Questions / Discrepancies

- The cache has no TTL, version field, or integrity validation beyond requiring
  a `sessionHistory` array.
- `owedFromLedger` and `compileOpenState` do not model explicit resolution
  events for every action type; their summaries are intentionally limited.

## 10. Related

- SPEC-001 covers the embedded engine's in-memory state log.
- SPEC-013 covers Codex tool/test event recording and compaction protocol.
- SPEC-015 covers the policy pipeline consuming these facts.
