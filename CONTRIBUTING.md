# Contributing to Harriet

Thank you for your interest in improving Harriet.

## Principles

1. **Deterministic policy first.** Policy decisions, fact collection, budgets, and ledger storage never make LLM calls.
2. **Zero runtime dependencies.** `src/` may only import Node.js built-ins (`node:*`) and internal modules.
3. **Host translation stays thin.** Put host-specific protocol shapes in `src/adapters/`, keeping core logic host-neutral inside `src/core/`, `src/config/`, and `src/runtime/`.
4. **Tests never touch real user state.** Always inject I/O or use disposable temporary directories (`mkdtempSync`).

## Local development

```bash
npm ci
npm run typecheck
npm test
npm run test:coverage
make build
```

## Spec impact workflow

Before modifying runtime behavior:

1. Check [`docs/specs/SPEC-INDEX.md`](docs/specs/SPEC-INDEX.md) to find the owning behavior specification.
2. Update the relevant specification and its Given/When/Then criteria when contracts change, or add a new spec from `docs/specs/_TEMPLATE.md`.
3. For purely internal refactors with no observable contract change, record `Spec impact: none` in your pull request description.
4. Keep user-facing changes noted under `[Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md).

## Commit Messages & Releases

Harriet follows [Conventional Commits](https://www.conventionalcommits.org/) and [Semantic Versioning](docs/specs/SPEC-018-semantic-versioning-and-releases.md) (`SPEC-018`):

- Format: `<type>[optional (scope)][!]: <description>`
- Allowed types: `feat` (minor), `fix`/`perf`/`revert` (patch), and `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore` (no bump). Add `!` or a `BREAKING CHANGE:` footer for breaking (`major`) changes.
- CI validates PR titles and pushed commit ranges automatically via `npm run commits:check`.
- Keep user-facing notes updated under `## [Unreleased]` in [`CHANGELOG.md`](CHANGELOG.md).

## Pull requests

- Keep PRs focused and small.
- Include positive, negative, and malformed/failure-path tests for new rules, parsers, or adapters.
- Verify `npm pack --dry-run` does not include unintended files before release.
