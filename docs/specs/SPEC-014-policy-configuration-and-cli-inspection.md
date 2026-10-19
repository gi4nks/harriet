# SPEC-014: Policy Configuration and CLI Inspection

**Status:** Implemented
**Date:** 2026-10-19
**Cluster:** Policy / Adapters / CLI

## Problem

Harriet's policy triggers and effects were difficult to inspect and customize.
Rules could be added or overridden by ID, but there was no disabled-only
override. Codex, Pi, and OpenCode also did not share project policy discovery,
and operators had no human-readable command to inspect active rules or recent
ledger actions.

## Behavior

1. Effective policy starts with built-in rules.
2. `~/.harriet/rules.yaml` is the optional global policy. Without
   `# extends: defaults`, it replaces the built-ins, preserving prior behavior.
   With the directive, it overlays built-ins by rule ID.
3. Project policy is `.harriet.yaml` or `rules.yaml` in the active project
   directory. `.harriet.yaml` takes precedence if both exist. Project rules
   overlay the effective global policy by ID and therefore preserve unrelated
   global rules.
4. A rule with `enabled: false` is removed from the effective policy. A
   disabled-only override may contain only `id` and `enabled`.
5. A project rule can restore a globally disabled built-in by supplying the
   same ID, `enabled: true`, and its complete `when`/`then` definition. The
   disabled-only form is not a re-enable marker.
6. Codex, Pi, and OpenCode use the same resolver. Pi/OpenCode integrations can
   provide an explicit project `cwd`; otherwise the host process working
   directory is used.
7. `harriet rules` prints policy source paths and active rule conditions and
   actions. `harriet log` prints up to 15 latest non-pass ledger entries for
   today. `harriet lint` validates the effective policy; an explicit file path
   validates that file.
8. Prompt action rules default to session deduplication. A rule can set
   `then.dedupe_scope: none` to emit on every matching prompt event; this is used
   by the built-in spec preflight reminder.

The supported facts, conditions, action kinds, host event matchers, and
host-specific action semantics remain code-defined. This change makes existing
policy vocabulary configurable; it does not add a new rule language.

## Acceptance Criteria

- **G1 — Disable a built-in:** Given an extending global policy with
  `spec-sync` set to `enabled: false`, when policy is resolved, then that rule
  is absent and other built-ins remain active.
- **G2 — Layer project policy:** Given global and project policies, when they
  define the same ID, then the project definition wins while unrelated global
  and built-in rules remain active.
- **G3 — Project-only policy:** Given only a project policy, when resolved,
  then its rules overlay built-ins.
- **G4 — Filename precedence:** Given both `.harriet.yaml` and `rules.yaml` in
  the project, when resolved, then `.harriet.yaml` is used.
- **G5 — Host parity:** Given project policy and a project `cwd`, when Pi or
  OpenCode evaluates a matching tool event, then the project rule is enforced.
- **G6 — Explain active policy:** Given `harriet rules`, when policy is valid,
  then output includes sources, active rule IDs, trigger conditions, and
  actions.
- **G7 — Inspect ledger:** Given more than 15 non-pass ledger rows, when
  `harriet log` runs, then it displays only the latest 15 non-pass entries.
- **G8 — Safe configuration errors:** Given invalid YAML, `harriet lint`
  reports an error and returns a failing exit code.
- **G9 — Restore a disabled built-in:** Given a global disabled-only entry and a
  project definition with the same ID plus `enabled: true`, `when`, and `then`,
  when layers resolve, then the project definition is active.
- **G10 — Repeat a per-event policy reminder:** Given a rule with
  `dedupe_scope: none`, when it matches multiple prompt events in one session,
  then Harriet emits the action for every event.

## Verification

- `src/core/rule-source.test.ts`
- `src/config/rules.test.ts`
- `src/cli/harriet.test.ts`
- `src/adapters/pi.test.ts`
- `src/adapters/opencode.test.ts`
- Full project checks: `npm test`, `npm run typecheck`, `make build`.

For host action semantics, see SPEC-015 and SPEC-017. For ledger behavior, see
SPEC-016. Operator instructions are consolidated in `docs/handbook.md`.
