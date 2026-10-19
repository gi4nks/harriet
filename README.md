# Harriet

**A deterministic execution and policy layer for coding agents.**

The model may propose an action. Harriet checks the available facts, rules and
budgets, then decides which response the host adapter can enforce. State,
policy decisions and audit records stay outside the model's conversation.

> Harriet is a policy and execution control layer. It is not an operating
> system sandbox, and it cannot make an unsafe host or tool safe by itself.

## What Harriet does

- Classifies requests and evaluates configurable rules against observed facts.
- Produces host actions such as pass, nudge, rewrite, gate or stop continuation.
- Applies session-scoped deduplication and bounded continuation/nudge budgets.
- Records decisions in date-sharded JSONL ledger files.
- Supports observe-only evaluation so candidate actions can be recorded without
  applying them.
- Provides host adapters for Codex, OpenCode and Pi, plus the `harriet` CLI.
- Includes a YAML policy linter and built-in default rules.

Harriet is written in TypeScript ESM. The core has no third-party runtime
dependencies; tests and build tooling are development dependencies.

## How it works

```mermaid
flowchart LR
    Host[Agent host event] --> Adapter[Host adapter]
    Adapter --> Facts[Fact collection]
    Facts --> Policy[Deterministic policy evaluation]
    Policy --> Budget[Budgets and session deduplication]
    Budget --> Decision[Host response]
    Policy --> Ledger[Append-only JSONL ledger]
    Budget --> Ledger
```

The model is not asked to make Harriet's policy decision. Adapters normalize
host input into facts and translate the evaluated action back into the host's
supported response format. See [the architecture guide](docs/architecture.md)
for module boundaries, data flow and limitations.

## Integrations

| Host | Adapter | Notes |
| --- | --- | --- |
| Codex CLI | `src/adapters/codex.ts`, `src/cli/harriet.ts` | Hook event protocol and `harriet on …` CLI entry point. |
| OpenCode | `src/adapters/opencode.ts` | Host event parsing and response serialization. |
| Pi | `src/adapters/pi.ts` | Extension event parsing and response serialization. |

Host protocols evolve independently. Check the relevant adapter and its tests
before relying on a particular event or response field.

## Install from source

Requirements: Node.js 18 or newer and npm.

```bash
git clone https://YOUR_GITEA_HOST/YOUR_USERNAME/harriet.git
cd harriet
npm ci
npm test
npm run typecheck
make build
npm link
```

`npm link` makes the built `harriet` command available on the local PATH. The
Codex hook example is in [`docs/codex-hooks.example.json`](docs/codex-hooks.example.json).
Review and merge it into your Codex configuration rather than replacing
existing hooks. OpenCode and Pi integration examples and operational details
are in the [manual](docs/harriet-manual.md).

To develop without linking globally:

```bash
npm ci
npm test
npm run typecheck
make build
```

## Policy configuration

The Codex CLI loads rules in this order:

1. `~/.harriet/rules.yaml`
2. `rules.yaml` in the current working directory
3. Harriet's built-in defaults

The OpenCode and Pi adapters use the global policy or built-in defaults; they
do not load a repository-local `rules.yaml` in the current implementation.

To extend the defaults, start a policy file with:

```yaml
# extends: defaults
```

Rules can then be added or overridden by ID. Without that directive, a custom
file replaces the default rules. Validate a policy before using it:

```bash
harriet lint ~/.harriet/rules.yaml
```

The CLI stores its ledger under `~/.harriet/ledger/`, split by date. Treat the
ledger as local operational data; inspect retention and permissions for your
environment before sharing it.

## Observe-only mode

The Codex CLI shim supports `HARRIET_MODE=observe`. In this mode it records
candidate decisions but does not apply nudges, gates, rewrites or stop
continuations:

```bash
HARRIET_MODE=observe harriet on prompt < payload.json
```

The core and adapter APIs also expose an `observeOnly` option. See the manual
for the behavior and limits of each host integration.

## Safety and limitations

- Harriet evaluates only facts it can collect. Unknown facts generally cannot
  satisfy a rule condition.
- A policy result is only as complete as the host event, fact collectors and
  adapter response contract.
- Harriet does not isolate processes, restrict filesystem access, or replace
  host permissions and confirmation dialogs.
- Tool calls made by an agent outside a wired adapter are outside Harriet's
  control.
- Ledger records can contain session identifiers and operational metadata;
  keep them local unless they have been reviewed and sanitized.
- The project currently has no `LICENSE` file. Until a license is selected and
  added, public visibility does not grant permission to reuse or redistribute
  the code.

## Development commands

```bash
npm test             # Vitest suite
npm run typecheck    # TypeScript type check
make build           # distributable JavaScript and CLI permissions
make demo            # flight-booking example
make demo-linkedin   # LinkedIn job-scraper example
make demo-greenhouse # greenhouse job-scraper example
make demo-omlx       # oMLX example; requires a configured endpoint/key
```

Tests use injected dependencies and temporary data where file I/O is needed.
Do not point test ledger paths at a real `~/.harriet` directory.

## Documentation

- [Architecture and trust boundaries](docs/architecture.md)
- [Operational manual](docs/harriet-manual.md)
- [Tutorial](docs/tutorial.md)
- [Behavior specifications](docs/specs/SPEC-INDEX.md)
- [Known specification gaps](docs/specs/SPEC-ISSUES.md)
- [Codex hooks example](docs/codex-hooks.example.json)

## Contributing

Before changing behavior, read [`AGENTS.md`](AGENTS.md) and the relevant
specification in `docs/specs/`. Keep policy decisions deterministic, keep
host-specific protocol handling in adapters, and add focused tests for normal,
denied, malformed and failure paths. Update the relevant specification when
behavior changes.

Run `npm test`, `npm run typecheck` and `make build` before proposing a change.
Please include the host, event type and a minimal sanitized payload when
reporting an integration issue. Never attach API keys, `.env` contents, or raw
ledgers containing private session data.

## Project status

Harriet is actively developed. Adapter contracts and built-in policies may
change; review release notes and the relevant specifications before upgrading.
