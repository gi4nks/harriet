# SPEC Template — use for every Harriet behavior specification

> Copy this file to `docs/specs/SPEC-XXX-<slug>.md` and fill in. Keep it in **English**.
> Every claim must be traceable to code. Cite `path:line` evidence. If behavior is
> ambiguous in code, record it in section 9 as an open question — never invent behavior.

```markdown
# SPEC-XXX: <Feature Name>

- **ID**: SPEC-XXX
- **Cluster**: Config | Host Policy | Persistence | Runtime | Adapters | CLI | Release
- **Status**: Draft | In Review | Accepted | Implemented
- **Date**: 2026-11-21
- **Source**: verified from code and tests (files listed in §8)

## 1. Purpose
Why this feature exists and the contract it defines.

## 2. Scope
- **In scope**: …
- **Out of scope**: …
- **Entry points**: (public API exports, CLI subcommands, adapter entry points)

## 3. Data Model
Entities and fields the feature reads or writes.

## 4. Flows

### 4.1 Happy path
Numbered, concrete steps.

### 4.2 Edge cases & error handling
Known branches, validation failures, and fail-open rules.

## 5. Invariants & Business rules
- Rules that MUST never be violated.

## 6. Operator / Host Surface
CLI stdout/stderr/exit codes or host adapter return shapes.

## 7. Acceptance criteria (Given/When/Then)
- **G1**: Given … When … Then …
- **G2**: …
- **G3**: …

## 8. Key implementation map
| Concern | File(s) |
|---|---|

## 9. Open questions / discrepancies
- Any spec-vs-code mismatch or deferred capability.

## 10. Related
- Other SPEC IDs, `AGENTS.md` invariants, and regression test files.
```

## Rules of the road
1. Each spec MUST have at least 3 Given/When/Then acceptance criteria.
2. Assign the next sequential ID in `SPEC-INDEX.md`.
3. One feature per file under `docs/specs/SPEC-XXX-<slug>.md`.
4. Keep specifications verified against actual code and regression tests.
