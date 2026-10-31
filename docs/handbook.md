# Harriet Handbook

This handbook is the single detailed guide for operators and developers. It
covers both ways to use Harriet, host integrations, policy configuration,
architecture, development, and known limits. The repository README remains the
short project introduction; behavior contracts live in `docs/specs/`.

> **Trust boundary:** Harriet is a policy layer, not a process, filesystem, or
> network sandbox. It can only act on events delivered by a configured host
> integration, and the host decides how to apply its response.

## 1. What Harriet does

Harriet keeps selected decisions outside an agent's language model. Depending
on the integration, it can classify prompts, evaluate deterministic rules,
add context, request clarification, block or rewrite a tool call, ask an agent
to continue, and record the result in a local ledger.

The model does not make Harriet's policy decision. Harriet does not launch or
proxy the agent, and it does not observe events that the host does not send to
its adapter.

### Two execution paths in one package

The repository contains two distinct runtimes. Installing a host adapter does
not start the embedded goal engine.

| Runtime | Main code | Purpose | Typical caller |
|---|---|---|---|
| Host policy adapters | `src/core/`, `src/adapters/`, `src/cli/harriet.ts` | Evaluate host prompt, tool, and session events against facts and rules; translate actions into host responses. | Codex hooks, Pi extensions, OpenCode plugins |
| Embedded goal engine | `src/orchestrator.ts`, `src/state/`, `src/dsl/`, `src/tools/`, `src/recovery/` | Run a bounded agent/tool loop against a caller-supplied LLM and tool set. | A TypeScript application importing Harriet as a library |

The flight-booking demo exercises the embedded goal engine. It is independent
of the host guardrails described in the rest of this handbook.

## 2. Install and connect a host

### Build from source

Runtime: Node.js 18 or newer. Development and CI tests use Node.js 22 or newer.

```bash
npm ci
npm test
npm run test:coverage
npm run typecheck
make build
npm link
```

`npm link` exposes the built `harriet` CLI on the local PATH. Check it with:

```bash
command -v harriet
harriet rules
harriet lint
```

### Codex hooks

The example at [`codex-hooks.example.json`](codex-hooks.example.json) connects
Codex hook events to the CLI. Merge the entries with your existing hook
configuration; do not replace unrelated hooks. The command must resolve on the
host's PATH, or be changed to the absolute path of `dist/cli/harriet.js`.

The example connects session start, prompt submission, pre-tool checks for
Bash and editing tools, post-tool recording, and stop verification. Its
coverage is exactly the events and matchers in that file. In particular, a
rule for a host tool is ineffective if no configured hook sends that tool's
event to Harriet.

Codex invokes commands in a separate process and passes event JSON through
stdin. The CLI's `on <event>` command writes the host response to stdout:

```text
Codex event → harriet on <event> → policy decision → Codex hook response
```

### Pi and OpenCode

The package exports `registerPiExtension` and `createHarriet` from
`src/adapters/pi.ts` and `src/adapters/opencode.ts`. They are in-process
adapters: the host plugin or extension must import and wire the relevant
functions. This repository does not include a universal installer for every
Pi or OpenCode version. Host APIs and event support can change; validate the
adapter against the version you use.

Pass the active project directory as `cwd` when the host process's working
directory may differ. Otherwise the adapters use `process.cwd()`. Adapter
policy is loaded when the adapter evaluates an event, so restart a host plugin
if its wrapper captured stale configuration or a stale build.

## 3. Architecture and decision flow

```mermaid
flowchart LR
    Host[Host event] --> Adapter[Host adapter]
    Adapter --> Facts[Fact collection]
    Facts --> Triage[Prompt triage]
    Triage --> Policy[Rule evaluation]
    Policy --> Bounds[Deduplication and budgets]
    Bounds --> Result[Host-specific response]
    Policy --> Ledger[Local JSONL ledger]
    Bounds --> Ledger
    Result --> Host
```

| Module | Responsibility |
|---|---|
| `src/core/facts.ts` | Collect Git, ledger, prompt, and verification facts with injectable I/O. |
| `src/core/triage.ts` | Normalize facts and classify prompt intent, band, risk, and confidence. |
| `src/core/policy.ts` | Parse rules, match conditions, select actions, deduplicate, and lint conflicts. |
| `src/core/defaults.ts` | Define built-in policy rules. |
| `src/config/rules.ts`, `src/core/rule-source.ts` | Load and layer built-in, global, and project rules. |
| `src/core/orchestrator.ts` | Join triage/policy with continuation and injection budgets; produce rows and candidate/enforced actions. |
| `src/core/ledger.ts`, `src/core/facts-cache.ts` | Persist policy outcomes and bridge selected facts between hook events. |
| `src/adapters/` | Translate each host event and apply the host's supported response shape. |
| `src/cli/harriet.ts` | Implement `harriet on`, `rules`, `lint`, `log`, and `status`. |
| `src/orchestrator.ts` and the engine modules | Implement the separate embedded goal/tool loop. |

Facts are evidence available to Harriet, not guarantees about host behavior.
Missing facts remain unknown; conditions requiring unknown values do not
match. Git inspection uses bounded commands, and collector I/O is injectable
for tests.

## 4. Host policy behavior

### Prompt classification

Prompt triage uses deterministic text heuristics and supplied facts. Intent
labels include `fix`, `implement`, `add`, `review`, `analyze`, `design`, and
`other`. The classifier recognizes common Italian action verbs for fixes,
implementation, and additions, plus English deictics and selected Italian
clitic forms. Intent detection is heuristic, so unseen phrasing can pass
without a preflight reminder. Token count is an estimate based on prompt
length, not a model tokenizer.

The output band is one of `PASS`, `NUDGE`, `REQUIRE`, or `GATE`. A known
substantive source change without a spec has highest classification priority;
a short unresolved deictic request can require clarification; missing HTML for
a structured analysis can produce a nudge. Low-confidence `NUDGE` results
fail open by default. This classifier is a heuristic signal, not a semantic
understanding guarantee.

### Rules and actions

Rules match either prompt facts or tool facts. Conditions within one `when`
map are combined; `|` separates alternatives for supported string fields.
Tool argument matching uses a regular expression, falling back to a literal
substring if the expression is invalid. The parser supports the documented
Harriet rule subset, not arbitrary YAML.

Current action kinds are `inject_nudge`, `inject_context`, `require_clarify`,
`gate_deny`, `gate_rewrite`, `stop_veto`, and `log_only`. For conflicting
blocking actions in a category, policy selects the higher-priority action;
prompt and log actions may coexist. Prompt actions are deduplicated by rule and
session by default; `dedupe_scope: none` emits on every matching event. Tool
decisions include the turn in their deduplication key.

`runTurn` allows one stop continuation by default and has a default 500-byte
nudge/context budget. It counts UTF-8 bytes for the exact body the adapter
emits: inline text, or the reference string when inline text is absent. The
ledger records the same byte count.

The declared enforcement strengths are:

| Action | Codex | OpenCode | Pi |
|---|---|---|---|
| `inject_nudge`, `inject_context` | Context nudge | Context nudge | Context nudge |
| `require_clarify` | Block/continue | Nudge | Nudge |
| `gate_deny`, `gate_rewrite` | Block | Block | Block |
| `stop_veto` | Block/continue | Nudge | Nudge |
| `log_only` | Pass | Pass | Pass |

The host may interpret or constrain these results. For example, Pi and
OpenCode do not have the same stop-veto semantics as Codex.

### Built-in rules

The defaults in `src/core/defaults.ts` currently include:

| Rule | Purpose |
|---|---|
| `clarify-deictic` | Nudge on a short, unresolved deictic prompt using workspace-neutral wording. |
| `feature-report` | Request an HTML artifact for structured analysis/design requests. |
| `spec-preflight` | In repositories with `docs/specs`, remind the agent on each recognized fix, implementation, or add request to inspect the spec index and relevant contract before source edits. This is a prompt reminder, not a verified block. |
| `spec-sync` | In repositories with `docs/specs`, stop a substantive `src/**` change when `docs/specs/**` is untouched. |
| `tests-sync` | Nudge when substantive source edits have no recognized test-file change. |
| `test-after-edits` | Nudge when recorded edit/write events remain since the last recognized successful test. |
| `completion-verification` | Stop or nudge on a recognized completion claim with verification debt. |
| `loop-break` | Deny a Bash call after three consecutive recorded failures with the same signature (reset by any intervening `tool_result` or passing `test_run`). |
| `deny-secrets` | Deny configured destructive shell patterns such as `rm -rf`. |
| `deny-env-read`, `deny-env-read-tool` | Deny selected shell or Read attempts to access environment secrets. |
| `deny-git-destructive` | Deny selected destructive Git commands. |
| `deny-force-push` | Deny detected Git force-push commands. |
| `dependency-review` | Record a dependency-install/addition event without blocking. |

Patterns are deliberately finite and are not a complete security policy.
Inspect the actual effective rules with `harriet rules`.

## 5. Configure policy

### Layering

The effective policy is resolved in this order:

1. Built-in rules.
2. Optional global policy: `~/.harriet/rules.yaml`.
3. Optional project policy: `.harriet.yaml` or `rules.yaml` in the active
   project directory. `.harriet.yaml` takes precedence if both exist.

A global file without `# extends: defaults` replaces the built-ins, preserving
the existing behavior. With that directive, it overlays the built-ins by rule
ID. Project rules overlay the effective global rules by ID and do not discard
unrelated rules.

Use a disabled-only entry to disable a built-in:

```yaml
# ~/.harriet/rules.yaml
# extends: defaults
- id: spec-sync
  enabled: false
```

Recommended personal defaults disable Harriet-specific documentation
conventions outside this repository while retaining the other built-ins:

```yaml
# ~/.harriet/rules.yaml
# extends: defaults
- id: spec-sync
  enabled: false
- id: feature-report
  enabled: false
```

To turn `spec-sync` back on only in the Harriet repository, create a
`rules.yaml` at that repository's root with a project override:

```yaml
# extends: defaults
- id: spec-sync
  enabled: true
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, reason: "Update the relevant specification and the AGENTS.md change log, then stop." }
```

When a disabled rule has been removed from the global effective policy,
`enabled: true` must include its `when` and `then` definition so the project
policy can restore it. A standalone `id` plus `enabled: true` is not a
re-enable marker. If both project filenames exist, `.harriet.yaml` wins.

With these examples, the global effective policy still includes the built-in
destructive-command and secret-read rules, `loop-break`, `test-after-edits`,
and `completion-verification`. The host must still send matching events to
Harriet, and stop-veto strength varies by host. These controls do not replace
host permissions or an OS sandbox.

### Add or override a rule

```yaml
# extends: defaults
- id: deny-production-reset
  when: { tool: "Bash", arg_match: "kubectl\\s+delete\\s+namespace\\s+prod" }
  then: { action: gate_deny, reason: "Review production namespace deletion" }
```

The supported condition keys and actions are code-defined. Use an existing
condition vocabulary, keep blocking rules specific, and validate the effective
policy:

```bash
harriet rules
harriet lint
harriet lint ./rules.yaml
```

`harriet lint` with no path checks the effective layered policy. Passing a path
checks that file's rule text. `harriet rules` shows source paths, conditions,
and actions.

## 6. CLI and operational state

| Command | Purpose |
|---|---|
| `harriet on <event>` | Codex hook entry point; reads event JSON from stdin and writes protocol JSON to stdout. |
| `harriet rules` | Show loaded policy sources and active rules. |
| `harriet lint [path]` | Validate the effective policy or one policy file. |
| `harriet log` / `harriet status` | Print the latest 15 non-pass rows from today's ledger. |

The date-sharded ledger is stored under `~/.harriet/ledger/` using UTC dates.
It records host/session/event, action, rule ID, and selected outcome details.
It can also supply limited session history for verification and loop rules.
The ledger is ordinary local JSONL: it is not signed, tamper-evident, or a
security-grade audit log. Treat it as private operational data.

The facts cache is stored under `/tmp/harriet/<session>/facts.json`. It is
best-effort and ephemeral. A cache read/write error falls back to live
collection or no cached facts; it does not establish that a rule's required
facts were collected.

Inspect recent interventions:

```bash
harriet log
```

For detailed investigation, filter the ledger by session or action with a JSONL
tool such as `jq`. Do not share raw ledgers without reviewing session IDs and
other operational metadata.

### Observe-only mode

The CLI and adapters support `HARRIET_MODE=observe` or an `observeOnly` API
option. Harriet evaluates candidate actions and records them but suppresses
enforcement at the decision boundary:

```bash
HARRIET_MODE=observe harriet on prompt < payload.json
```

Observe-only is useful for checking custom rules. It is not proof that the
host's normal enforcement path will behave identically.

## 7. Embedded goal engine

The separate library runtime runs a bounded loop around a caller-supplied
`LlmInterface` and registered tools. The full flight-booking demonstration is
in [`use-cases/flight-booking.ts`](../use-cases/flight-booking.ts):

```bash
make demo
```

The caller provides:

1. An LLM implementation returning a bounded `LlmProposal`.
2. Tool executors and `ToolMetadata` input/output schemas.
3. An `EventLog`, optional `ToolRegistry`, memory store, and budgets.
4. A task passed to `Orchestrator.runTurn()`.

The engine parses and compiles a `GoalSpec`, validates tool input before
execution and output after execution, records verified facts, evaluates
progress and constraints, and chooses a bounded recovery or terminal result.
The model cannot mark goals satisfied or rewrite verified tool facts.

Core exports are collected in `src/index.ts`. Relevant modules are:

| Module | Responsibility |
|---|---|
| `src/state/` | Immutable state transitions and append-only in-memory event log. |
| `src/dsl/` | Goal predicates compiled into state evaluators. |
| `src/tools/` | Tool registry, schemas, metadata, and validation. |
| `src/progress/` | Progress score, status, signatures, and fingerprints. |
| `src/recovery/` | Turn/tool/time budgets and bounded repair/recovery decisions. |
| `src/escalation/` | Structured requests for human intervention. |
| `src/context/`, `src/memory/` | Budgeted model context and optional memory retention. |
| `src/observability/` | Phase traces, summaries, and replay without an LLM call. |
| `src/llm/` | Proposal parser and optional OpenAI-compatible oMLX adapter. |

This engine is not invoked by installing a host policy adapter. Applications
must import and call the library API themselves.

## 8. Host adapters and protocol boundaries

### Codex

`src/adapters/codex.ts` maps prompt, stop, pre-tool, post-tool, session-start,
and compatibility events. `serializeCodex` emits fields supported by the
specific event. In particular, Stop continuation uses `decision: "block"` and
`reason`; PostCompact does not accept injected context, so session state is
restored through `SessionStart(source=compact)`.

The example hook file is an integration template, not a guarantee that every
tool is covered. Review its matchers when adding tools or changing local host
configuration.

### Pi

`registerPiExtension` handles input/before-agent prompts, tool calls/results,
settled turns, and pre-compaction state. A matching `gate_deny` returns
`{ block: true, reason }`; a rewrite mutates the supplied input object. A
`stop_veto` is delivered as a follow-up message when the agent is idle, not as
a Codex-style hard stop.

### OpenCode

`createHarriet` returns handlers for chat messages, tool execution before and
after, compaction, permission asks, and idle events. Tool denial throws an
error; rewrite updates the provided arguments. The declared `permission.ask`
handler is inert unless the integration explicitly marks that event as live.
Stop obligations are added as nudges/compaction context rather than Codex
continuations.

These adapters share policy evaluation but not host semantics. A mocked adapter
test verifies Harriet's mapping; it does not prove a real host version accepts
or honors the response. Keep host-level integration checks in addition to unit
tests.

## 9. Security, limitations, and troubleshooting

### What Harriet cannot guarantee

- It does not restrict process privileges, filesystem access, or network use.
- It cannot inspect tool calls outside configured adapter checkpoints.
- A blocking rule can only match the facts and patterns available to it.
- Missing Git or ledger data may leave facts unknown; unknown conditions do not
  automatically become true.
- `bypassPermissions` and host-specific behavior can change which gates are
  honored.
- Ledger files can be edited or deleted by the local account.
- Embedded-loop tool validation only applies to calls made through that loop.

Keep host permission prompts, OS controls, backups, secret management, and
review of destructive actions enabled. Harriet is an additional guardrail.

### Troubleshooting checklist

**A rule does not trigger**

1. Run `harriet rules` and confirm that the rule is in the effective policy.
2. Run `harriet lint` and fix reported configuration errors.
3. Confirm the host sends the expected event and tool name to Harriet.
4. Check the rule's condition against the collected facts; `null` does not
   satisfy a required boolean/count condition.
5. Confirm observe-only mode is not suppressing enforcement.
6. Check the session ledger for the rule ID, action, and deduplication history.

**A nudge appears but the agent continues**

That is expected for a nudge. Only actions and host events with blocking
semantics can prevent the host from continuing; `stop_veto` is a Codex block
but a weaker nudge in Pi and OpenCode.

**A policy edit is not visible**

Run `harriet rules` from the intended project directory. `.harriet.yaml` wins
over `rules.yaml`. For in-process host integrations, ensure the adapter receives
the active project `cwd` and reload/restart the plugin if its wrapper retains
old state.

**Loop-break does not activate**

The same failure signature must be recorded three consecutive times in the
session history. Different command arguments or error signatures reset the
consecutive count.

## 10. Development and specifications

```bash
npm ci
npm test
npm run typecheck
make build
make demo
```

The source has no third-party runtime dependencies. Tests inject filesystem,
ledger, and host dependencies; tests that exercise filesystem behavior must
use temporary paths, never real user data or `~/.harriet`.

Before changing behavior:

1. **Before editing source, perform a spec impact check.** Read
   `specs/SPEC-INDEX.md`, locate the spec that owns the affected behavior, and
   compare the requested change with its contract.
2. If the behavior is already specified, update that spec's status, evidence,
   and Given/When/Then criteria when the intended or actual behavior changes.
   If no spec owns the behavior, create one from [`specs/_TEMPLATE.md`](specs/_TEMPLATE.md),
   assign the next ID in the index, and record discovered code/spec gaps in
   `specs/SPEC-ISSUES.md`.
3. If the change has no observable contract impact (such as formatting or a
   purely internal refactor), record `Spec impact: none` in the change summary
   instead of creating a spec with no behavioral value.
4. Keep policy deterministic and host protocol translation in adapters.
5. Add focused tests for positive, negative, malformed, and failure paths.
6. Update the relevant issue entry when a documented gap is fixed.
7. Run tests, typecheck, build, and `harriet lint` when policy changes.

The built-in `spec-preflight` rule injects this reminder for recognized
implementation intents. It does not inspect the spec contents or prove that the
agent completed the review. The written contributor workflow remains required;
the reminder is not a verified block or automated CI gate.

The spec registry is [`specs/SPEC-INDEX.md`](specs/SPEC-INDEX.md); the known
cross-cutting findings are in [`specs/SPEC-ISSUES.md`](specs/SPEC-ISSUES.md).
Every feature contract has implementation evidence and Given/When/Then
acceptance criteria. The specs are intentionally separate so a reviewer can
trace a behavior to its owning module and tests.

## 11. Project and release status

Harriet is actively developed and released under the [MIT License](../LICENSE).
Pull requests run an npm dependency audit, tests with V8 coverage thresholds,
TypeScript type checking, and a production build. The HTML and LCOV reports are
published as workflow artifacts. Adapter contracts and built-in policy may
evolve; consult the specifications before upgrading.

### Semantic versioning and releases

Harriet uses stable `MAJOR.MINOR.PATCH` SemVer. `package.json` is authoritative;
`package-lock.json` must carry the same version. Annotated Git tags use `vX.Y.Z`.
Conventional Commit types determine the proposed level: `feat` is minor,
`fix`/`perf`/`revert` are patch, and `!` or a `BREAKING CHANGE:` footer is major.
Other commit types do not cause a version bump. Keep user-facing notes in the
`[Unreleased]` section of the root `CHANGELOG.md`.

Run `make release-dry-run` to inspect the proposal. For the initial tag in a
checkout without SemVer tags, commit the current version state first and run
`make release-bootstrap`. `make release-apply` requires a clean worktree and
creates a release commit plus a local annotated tag. Review and push them to
the intended remote explicitly. CI validates version tags; it does not publish
a hosted release or npm package.
