# ADR 0005: Safe Installer — Idempotent, Preserves Unrelated User Hooks

Status: Accepted
- **Date**: 2026-12-21
- **Deciders**: gi4nks

## Context

`harriet install` and `harriet uninstall` mutate host agent hook configurations (`~/.codex/hooks.json`, `~/.gemini/config/hooks.json`, adapter-specific configs via `src/installer.rs`). These files are shared resources: users may already have hooks from other tools. A destructive installer that overwrites the whole file, or a re-run that duplicates entries, would corrupt unrelated user configuration. Uninstall must not remove hooks it did not install.

## Decision

1. **Idempotent install**: running `harriet install` multiple times converges to the same state — Harriet-managed hook entries are replaced, never duplicated.
2. **Preserve unrelated hooks**: installation and uninstallation only touch entries belonging to Harriet; all other user hooks are preserved byte-for-byte in behavior.
3. **Symmetric uninstall**: `harriet uninstall` removes only Harriet's entries, leaving user hooks and file structure intact; it is safe to run repeatedly.

## Consequences

- Users can safely manage Harriet alongside other hook tools without manual config merging.
- Tests must use temp dirs and never touch real user config/ledger/hook files (invariant #2 in `AGENTS.md`).
- Hook protocols remain fail-open (ADR 0003): installer errors surface on stderr and never block the agent's stdout path.
