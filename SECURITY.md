# Security Policy

## Trust Boundary

Harriet is a **deterministic policy and guardrail layer**, not an operating-system, filesystem, or network sandbox.

- It only observes events sent by a configured coding agent host (such as Claude Code, Codex CLI, OpenCode, Pi, or Antigravity).
- Regex-based shell and file safety rules (`preset:safety`) provide defense-in-depth ("speed bumps") and local audit records, not airtight OS isolation. Commands run outside configured hooks, obfuscated scripts, or alternate interpreters may bypass static pattern matching.
- Local JSONL ledger files and ephemeral facts caches are plain local files without cryptographic signing or tamper resistance.

Always keep host permission prompts, OS/container sandboxing, secret management, and manual review of destructive operations enabled.

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities, bypasses in critical invariants, or unintended secret exposure.

Instead, report the issue privately using **GitHub Security Advisories** ("Report a vulnerability" in the repository's Security tab) with:

- Harriet version and host integration affected
- Minimal reproduction steps and sample payload/configuration
- Expected vs. actual policy decision

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
