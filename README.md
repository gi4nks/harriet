# Harriet

**A deterministic execution and policy layer for coding agents.**

The model may propose an action. Harriet evaluates available facts and rules,
then returns a decision the connected host can apply. It can add context,
request clarification, block or rewrite selected tool calls, enforce bounded
continuations, and record decisions locally.

> Harriet is not an operating-system sandbox. It only sees events delivered
> by a configured host integration and cannot replace host permissions.

## Two ways to use Harriet

1. **Host guardrails:** connect Codex, Pi, or OpenCode events to Harriet's
   policy core through the adapters in `src/adapters/`.
2. **Embedded goal engine:** import the TypeScript library and run a bounded
   goal/tool loop with your own LLM and tools.

These are separate runtimes. Installing a host adapter does not start the
embedded goal engine. See the [Harriet Handbook](docs/handbook.md) for setup,
configuration, architecture, examples, and limitations.

## Build and verify

Requirements: Node.js 18 or newer and npm.

```bash
npm ci
npm test
npm run typecheck
make build
npm link
```

The source has no third-party runtime dependencies. `npm link` exposes the
`harriet` CLI locally. The [Codex hook example](docs/codex-hooks.example.json)
must be merged with existing host hooks; Pi and OpenCode integrations require
host-specific wiring.

## Try the embedded engine

```bash
make demo
```

This runs the flight-booking example using a scripted LLM proposal. It does
not call a real model or connect to the host policy adapters.

## Documentation

- [Harriet Handbook](docs/handbook.md) — the single detailed operator and
  developer guide.
- [Behavior specifications](docs/specs/SPEC-INDEX.md) — implementation-linked
  contracts and acceptance criteria.
- [Codex hook example](docs/codex-hooks.example.json)

## Project status

Harriet is actively developed. The repository currently has no `LICENSE` file;
public visibility alone does not grant permission to reuse or redistribute the
code. Please review the handbook and specifications before relying on an
adapter or policy in a workflow.
