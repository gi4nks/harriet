# Harriet

**A deterministic execution and policy layer for coding agents.**

The model may propose an action. Harriet evaluates available facts and rules,
then returns a decision the connected host can apply. It can add context,
request clarification, block or rewrite selected tool calls, enforce bounded
continuations, remind the agent to review the relevant behavior spec before a
recognized implementation request, and record decisions locally.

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

Runtime: Node.js 18 or newer. Development and CI tests use Node.js 22 or newer.

```bash
npm ci
npm test
npm run test:coverage
npm run typecheck
make build
npm link
```

The source has no third-party runtime dependencies. `npm link` exposes the
`harriet` CLI locally. The [Codex hook example](docs/codex-hooks.example.json)
must be merged with existing host hooks; Pi and OpenCode integrations require
host-specific wiring.

## Versioning and releases

Harriet uses stable Semantic Versioning (`MAJOR.MINOR.PATCH`), with
`package.json` as the source of truth and `package-lock.json` kept in sync.
Release tags use the `vX.Y.Z` form. Release levels are derived from
[Conventional Commits](https://www.conventionalcommits.org/): `feat` selects a
minor bump, `fix`/`perf`/`revert` select a patch bump, and `!` or a
`BREAKING CHANGE:` footer selects a major bump. Other commit types do not
trigger a release.

Record user-facing changes under `[Unreleased]` in `CHANGELOG.md`. For the
first release in a checkout with no SemVer tags, commit the current version
state and run `make release-bootstrap`, then push the annotated baseline tag
to the intended remote. Review the proposed bump with `make release-dry-run`.
`make release-apply` requires a clean worktree and creates the version/changelog
commit and annotated local tag. Review and push both explicitly; this command
does not publish a hosted release or package.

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

## License

Harriet is released under the [MIT License](LICENSE).

## Project status

Harriet is actively developed. Pull requests run an npm dependency audit, tests
with coverage gates, TypeScript type checking, and a production build. The CI
job publishes the HTML and LCOV coverage reports as artifacts. Please review
the handbook and specifications before relying on an adapter or policy in a
workflow.
