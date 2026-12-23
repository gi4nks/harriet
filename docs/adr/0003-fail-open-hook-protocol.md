# ADR 0003: Fail-Open Hook Protocol — stdout `{}` Exit 0, Diagnostics on stderr; `loop-break` Never Bypassable

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

Harriet runs as hook adapters for host agents (Codex, Claude Code, Antigravity, OpenCode, Pi) via stdin/stdout protocols (`src/adapters/`). If a hook crashes, emits malformed output, or errors during evaluation, the host may treat the failure as a denial or hang the agent loop. Blocking a coding agent because of an internal Harriet bug is worse than temporarily not enforcing a policy: the user loses productivity and trust, while correctness-critical enforcement is already covered by the deterministic, well-tested core (ADR 0001).

There is one deliberate exception. The `loop-break` rule signals a runaway agent loop and sets `allow_bypass_permissions: false`. Allowing a bypass (or a fail-open suppression) for this rule would let the exact failure mode it protects against — an agent looping with elevated permissions — proceed unchecked.

## Decision

1. **Fail open on stdout**: `harriet on` always writes a valid `{}` to stdout and exits `0`, even on internal errors, malformed stdin, or unexpected states.
2. **Diagnostics on stderr**: errors, warnings, and evaluation traces are surfaced on stderr so they are visible to humans and logs without polluting the machine-readable stdout channel.
3. **Adapter translation**: each adapter translates the canonical verdict into its host's protocol; `gate_rewrite` additionally emits `updatedInput` for hosts that support it (claude-code, codex, and antigravity; opencode/pi receive the canonical JSON verdict). Adapters never convert a fail-open `{}` into a denial.
4. **`loop-break` is immutable**: when the `loop-break` rule fires, it sets `allow_bypass_permissions: false` and must never be suppressed by a `bypassPermissions` flag or any fail-open path.

## Consequences

- A Harriet bug degrades to "no enforcement this round" instead of a stuck or blocked agent.
- stdout is a clean, parseable JSON channel for hosts; stderr is the only debugging surface.
- The `loop-break` invariant is a tested hard guarantee (see `tests/e2e.rs`), keeping the highest-severity protection intact even while everything else fails open.
- Users requiring fail-closed behavior for specific rules must layer stricter host configuration on top; Harriet itself stays fail-open by design.
