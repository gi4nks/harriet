# Spec: Synchronize the repository context layer strictly from the current codebase: refresh `CONTEXT.md` (concise, accurate, with an ADR index), audit all ADRs in `docs/adr/` (fix outdated details, add missing ADRs for real implemented decisions), and pass `flow context check` — without touching any application code, tests, or build/config files.

- **Date**: 2026-12-23 19:59:39 +0000
- **Branch**: flow/synchronize-the-repository-conte-20261223
- **Status**: Completed (4/4 tasks)

## Goal

Synchronize the repository context layer strictly from the current codebase: refresh `CONTEXT.md` (concise, accurate, with an ADR index), audit all ADRs in `docs/adr/` (fix outdated details, add missing ADRs for real implemented decisions), and pass `flow context check` — without touching any application code, tests, or build/config files.

## Non-Negotiable Constraints

- Do NOT modify application code (`src/**`), tests (`tests/**`), manifests, or build/config files (`Cargo.toml`, `Makefile`, `.flow.toml`, `.harriet.yaml`, CI workflows). Only `CONTEXT.md` and `docs/adr/**` may change.
- Use surgical `edit` (replace-don't-append) on `CONTEXT.md`; keep it under 100 lines and under 2000 tokens (`.flow.toml` `[context]` budgets).
- All documentation and ADRs in English (project invariant #6).
- New ADRs use the next sequential numbers (0006, 0007) and standard sections: Status, Date, Context, Decision, Consequences, Scope/Files.
- No ADR is superseded or removed: all five existing ADRs (0001–0005) represent real, accepted decisions and match the code except for the two factual errors noted below; do not invent supersessions.
- Leave `lint`/full-suite checks (`make check`) to `flow complete`; per-task verification is fast and targeted.
- Verified facts to encode (do not re-derive): `serialize_canonical` serves `harriet eval` (no `lens` exists); touched files come from `git status --porcelain` while diff-line counts use `git diff --numstat HEAD`; `updatedInput` is emitted for codex/claude-code/antigravity while opencode/pi receive canonical JSON; the facts TTL cache is a per-cwd `facts-<sha256>.json` file in the cache dir, invalidated by TTL expiry, ledger-length change, and `PostToolUse`.

## Tasks

- [x] **T1**: Create ADR 0006 "Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation" documenting the implemented decision that `src/runtime/host_runtime.rs` normalizes all host events into one canonical `NormalizedEvent`/`PolicyDecision` pipeline while `src/adapters/mod.rs` (`parse_host_payload`, `serialize_host_decision`, `serialize_canonical`, `VALID_HOSTS`) is the only host-aware layer; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections. | Files: docs/adr/0006-host-agnostic-core-adapter-translation.md | Verify: `test -s docs/adr/0006-host-agnostic-core-adapter-translation.md && grep -q "Status: Accepted" docs/adr/0006-host-agnostic-core-adapter-translation.md && grep -q "## Scope" docs/adr/0006-host-agnostic-core-adapter-translation.md`
- [x] **T2**: Create ADR 0007 "Declarative Rule Testing via .harriet-tests.yaml" documenting the implemented decision that policy rule behavior is asserted through declarative YAML/JSON suites run by `src/core/rule_test.rs` (`load_test_suite`, `run_test_suite`, `harriet test`) instead of hand-written Rust assertions, reusing `evaluate_rules`/triage facts; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections. | Files: docs/adr/0007-declarative-rule-testing.md | Verify: `test -s docs/adr/0007-declarative-rule-testing.md && grep -q "Status: Accepted" docs/adr/0007-declarative-rule-testing.md && grep -q "## Scope" docs/adr/0007-declarative-rule-testing.md`
- [x] **T3**: Fix the two outdated ADR details with surgical edits: in `docs/adr/0003-fail-open-hook-protocol.md` replace the incorrect claim that `updatedInput` is emitted "for hosts that support it (e.g., Pi)" with the actual behavior (`updatedInput` is emitted for claude-code, codex, and antigravity; opencode/pi receive the canonical JSON verdict); in `docs/adr/0004-ledger-append-only.md` replace "The cache is ephemeral process state only" with the actual behavior (facts are cached as per-cwd `facts-<sha256>.json` files in the cache directory, invalidated by TTL expiry, ledger-length change, and `PostToolUse` events). | Files: docs/adr/0003-fail-open-hook-protocol.md, docs/adr/0004-ledger-append-only.md | Verify: `grep -q "claude-code, codex, and antigravity" docs/adr/0003-fail-open-hook-protocol.md && grep -q "facts-" docs/adr/0004-ledger-append-only.md && ! grep -q "ephemeral process state" docs/adr/0004-ledger-append-only.md`
- [x] **T4**: Update `CONTEXT.md` via replace-don't-append edits only: fix the stale adapter bullet (remove nonexistent `lens`, state canonical JSON serves `harriet eval`), correct the facts bullet to "Git `--porcelain` touched files and `--numstat` diff-line facts", and add a short "## ADR Index" section listing ADRs 0001–0007 with one-line titles; keep the file under 100 lines. | Files: CONTEXT.md | Verify: `flow context check && test $(wc -l < CONTEXT.md) -lt 100 && git status --short`

## Execution Log

# Progress Log

## Goal
Synchronize the repository context layer strictly from the current codebase (do NOT modify application code, tests, or build/config files): 1. Inspect the repository layout, manifests, README, existing CONTEXT.md, and all files under docs/adr/. 2. Update CONTEXT.md using replace-don't-append so it stays concise (<100 lines, <2000 tokens) and accurately reflects: current architecture, key modules/entry points, shared helpers (reuse first), domain/safety invariants, and an index of all active ADRs. 3. Audit every ADR in docs/adr/: - Create missing ADRs for major real architectural decisions already implemented in the codebase (using the next sequential number and standard sections: Status, Date, Context, Decision, Consequences, Scope/Files). - Update outdated ADRs so paths, APIs, and details match the actual code. - Mark superseded ADRs clearly as 'Superseded by ADR-XXXX' (or remove empty/placeholder ADRs that do not represent real decisions). 4. Run 'flow context check' (and verify no application code was touched with git status) until all context budgets and checks pass.

Next task: done

## T1 — Create ADR 0006 "Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation" documenting the implemented decision that `src/runtime/host_runtime.rs` normalizes all host events into one canonical `NormalizedEvent`/`PolicyDecision` pipeline while `src/adapters/mod.rs` (`parse_host_payload`, `serialize_host_decision`, `serialize_canonical`, `VALID_HOSTS`) is the only host-aware layer; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections. [2026-12-23 19:55:26]
- **Verify**: `test -s docs/adr/0006-host-agnostic-core-adapter-translation.md && grep -q "Status: Accepted" docs/adr/0006-host-agnostic-core-adapter-translation.md && grep -q "## Scope" docs/adr/0006-host-agnostic-core-adapter-translation.md` passed (auto-verified by `flow`).

## T2 — Create ADR 0007 "Declarative Rule Testing via .harriet-tests.yaml" documenting the implemented decision that policy rule behavior is asserted through declarative YAML/JSON suites run by `src/core/rule_test.rs` (`load_test_suite`, `run_test_suite`, `harriet test`) instead of hand-written Rust assertions, reusing `evaluate_rules`/triage facts; include Status: Accepted, Date, Context, Decision, Consequences, Scope/Files sections. [2026-12-23 19:56:54]
- **Verify**: `test -s docs/adr/0007-declarative-rule-testing.md && grep -q "Status: Accepted" docs/adr/0007-declarative-rule-testing.md && grep -q "## Scope" docs/adr/0007-declarative-rule-testing.md` passed (auto-verified by `flow`).

## T3 — Fix the two outdated ADR details with surgical edits: in `docs/adr/0003-fail-open-hook-protocol.md` replace the incorrect claim that `updatedInput` is emitted "for hosts that support it (e.g., Pi)" with the actual behavior (`updatedInput` is emitted for claude-code, codex, and antigravity; opencode/pi receive the canonical JSON verdict); in `docs/adr/0004-ledger-append-only.md` replace "The cache is ephemeral process state only" with the actual behavior (facts are cached as per-cwd `facts-<sha256>.json` files in the cache directory, invalidated by TTL expiry, ledger-length change, and `PostToolUse` events). [2026-12-23 19:57:56]
- **Verify**: `grep -q "claude-code, codex, and antigravity" docs/adr/0003-fail-open-hook-protocol.md && grep -q "facts-" docs/adr/0004-ledger-append-only.md && ! grep -q "ephemeral process state" docs/adr/0004-ledger-append-only.md` passed (auto-verified by `flow`).

## T4 — Update `CONTEXT.md` via replace-don't-append edits only: fix the stale adapter bullet (remove nonexistent `lens`, state canonical JSON serves `harriet eval`), correct the facts bullet to "Git `--porcelain` touched files and `--numstat` diff-line facts", and add a short "## ADR Index" section listing ADRs 0001–0007 with one-line titles; keep the file under 100 lines. [2026-12-23 19:59:39]
- **Verify**: `flow context check && test $(wc -l < CONTEXT.md) -lt 100 && git status --short` passed (auto-verified by `flow`).
