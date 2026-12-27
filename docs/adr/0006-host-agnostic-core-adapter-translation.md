# ADR-0006: Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation

Status: Accepted

Date: 2026-02-10

## Context

Harriet must intercept events from multiple AI coding hosts (Codex, Claude Code, Antigravity, OpenCode, Pi), each of which delivers hook payloads in a different JSON shape and expects different response formats. Without a clear boundary, host-specific parsing/serialization logic tends to leak into policy evaluation, ledger recording, and triage logic, making the core hard to test and every new host integration expensive.

## Decision

The codebase enforces a strict host-agnostic core with a thin adapter layer:

1. **Canonical event pipeline**: `src/runtime/host_runtime.rs` (`process_event`) is the single entry point for all hosts. It accepts a canonical `NormalizedEvent` (host, event, session, tool, args, prompt, bypass_permissions, exit_code, stderr) and returns a canonical `PolicyDecision` (band + `MatchedAction` list). All downstream logic — config loading, facts collection, rule evaluation (`evaluate_rules`), ledger recording (`append_row`), session state restore, and facts-cache invalidation — operates solely on these canonical types and is completely host-blind.

2. **Adapter translation as the central host-aware protocol layer**: `src/adapters/mod.rs` performs host-specific payload translation:
   - `VALID_HOSTS` / `is_valid_host` define the supported host set.
   - `parse_host_payload` normalizes each host's raw stdin JSON into a `NormalizedEvent`, tolerating field aliases (`session_id`/`sessionId`, `tool_name`/`tool`, `tool_input.command`/`file_path`/`path`/`args`, etc.).
   - `serialize_host_decision` translates a `PolicyDecision` into host-specific output: native hook shapes (`hookSpecificOutput` with `permissionDecision`/`permissionDecisionReason`/`updatedInput`, `decision: block` for Stop events) for Codex/Claude-Code-style hosts, and a canonical JSON envelope for OpenCode/Pi.
   - `serialize_canonical` emits the shared `{kind, band, decision, actions[]}` envelope used by canonical hosts.

3. **Deliberate host awareness in installer and CLI plumbing (outside the policy core)**: `src/installer.rs` and `src/main.rs` are host-aware by design and are not part of the host-blind policy evaluation core:
   - `src/installer.rs` encodes host-specific hook installation and ownership-scoped uninstall (Claude Code/Codex merging into `"hooks"`, Antigravity's separate top-level `"harriet"` key, OpenCode/Pi TypeScript shims with marker enforcement, `HOSTS`, `harriet_hook_entry`).
   - `src/main.rs` handles `--host` CLI dispatch and validation (`is_valid_host`) for `init`, `on`, `install`, `uninstall`, plus `host_integration_hint` and `parse_host_payload`/`serialize_host_decision` selection.
   - Neither module influences rule evaluation, triage, facts, ledger persistence, or canonical runtime state: all decisions still flow through `NormalizedEvent` → `process_event` → `PolicyDecision`.

4. Hosts are added by extending the adapter, installer, and CLI plumbing layers (parsing aliases, serialization branch, hook layout, and hints); no changes to `src/core/` or `src/runtime/` are required.

## Consequences

**Positive**
- Core policy/triage/ledger logic is fully unit-testable without host fixtures.
- Adding a new host is an adapter-only change; bugs in one host's payload shape cannot corrupt other hosts.
- A single canonical decision format (`serialize_canonical`) keeps OpenCode/Pi integrations trivially inspectable.

**Negative / trade-offs**
- The adapter layer accumulates alias-tolerant parsing logic; payload ambiguity is resolved heuristically (e.g., `unwrap_or("default")` session fallback).
- Host-specific response quirks (Stop vs PreToolUse shapes) must be encoded in `serialize_host_decision`, which grows with each new host.
- Adding a host touches three integration surfaces (`src/adapters/mod.rs`, `src/installer.rs`, `src/main.rs`), while the host-blind core stays unchanged.

## Scope/Files

- `src/runtime/host_runtime.rs` — canonical `NormalizedEvent` type and host-blind `process_event` pipeline.
- `src/adapters/mod.rs` — `VALID_HOSTS`, `is_valid_host`, `parse_host_payload`, `serialize_host_decision`, `serialize_canonical` (central protocol translation layer).
- `src/installer.rs`, `src/main.rs` — deliberate host awareness limited to hook installation/uninstallation and `--host` CLI plumbing/dispatch.
- `src/core/policy.rs`, `src/core/triage.rs` — consume only canonical `PolicyDecision`/`Band`/`RuleAction` types.