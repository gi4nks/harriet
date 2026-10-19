# Harriet architecture

Harriet is a deterministic policy and execution layer for coding-agent hosts.
It receives host events, derives a bounded set of facts, evaluates policy
rules, applies rollout budgets, and serializes the resulting actions back to the
host. The policy engine does not delegate authorization to an LLM.

Harriet is **not a sandbox**. It can only influence behavior through host
integration points that are installed and supported by the host.

## System context

```mermaid
flowchart LR
    User[User] --> Host[Agent host]
    Model[LLM] <--> Host
    Host --> Adapter[Harriet adapter]
    Adapter --> Collect[Fact collectors]
    Collect --> Triage[Open-request triage]
    Triage --> Policy[Rule evaluator]
    Policy --> Guard[Budgets and deduplication]
    Guard --> Response[Adapter response]
    Response --> Host
    Policy --> Ledger[Append-only JSONL ledger]
    Guard --> Ledger
```

The model remains part of the host's normal conversation loop. Harriet does not
need an LLM call to evaluate a rule. It observes an event and applies
deterministic conditions to the event plus facts collected by the adapter.

## Repository map

| Module | Responsibility |
| --- | --- |
| `src/core/triage.ts` | Classifies an open request into a band and normalizes supplied facts. |
| `src/core/facts.ts` | Collects deterministic facts from the host context. |
| `src/core/facts-cache.ts` | Stores and reloads a small per-session fact cache for supported hook flows. |
| `src/core/policy.ts` | Parses policy structures and evaluates request/tool rules into candidate actions. |
| `src/core/defaults.ts` | Defines the built-in rules. |
| `src/core/rule-source.ts` | Resolves default extension and override semantics for rule text. |
| `src/core/orchestrator.ts` | Connects triage, rule evaluation, budgets, observe-only behavior and ledger writes. |
| `src/core/ledger.ts` | Appends JSONL decision records and derives open-state context from records. |
| `src/core/lint.ts` | Validates policy rule text without applying it. |
| `src/adapters/codex.ts` | Translates Codex hook events and supported responses. |
| `src/adapters/opencode.ts` | Translates OpenCode events and supported responses. |
| `src/adapters/pi.ts` | Translates Pi events and supported responses. |
| `src/cli/harriet.ts` | Exposes the Codex-oriented CLI shim and `lint` command. |
| `src/*` (engine) | The goal orchestrator, state transitions, bounded recovery, tool validation and traces. |

The lower-level orchestrator engine and the host policy layer serve related but
different paths. The engine (`src/orchestrator.ts`) coordinates an agent's
goal/tool loop when the caller embeds Harriet as a library. The policy layer
(`src/core/orchestrator.ts`) evaluates host events and returns actions for an
adapter. They share types and deterministic principles, but they are not one
single runtime pipeline.

## Host-event decision flow

```mermaid
sequenceDiagram
    participant H as Host
    participant A as Adapter
    participant F as Fact collectors
    participant O as Policy orchestrator
    participant L as Ledger
    H->>A: Hook or extension event
    A->>F: Event context and session metadata
    F-->>A: Available facts
    A->>O: Normalized event + policy source + budgets
    O->>O: Triage, evaluate rules, deduplicate, apply caps
    O->>L: Append decision row(s)
    O-->>A: Enforced and observed actions
    A-->>H: Host-specific response
```

### Facts and uncertainty

Facts are derived from event fields or local data available to the adapter.
They are inputs to rule conditions, not proof that the host will obey an
action. Fact collection should be deterministic, scoped to the current host
event and fail safely when optional information is unavailable. Unknown facts
do not become true merely because a rule expects them.

The CLI's Codex path can use the session ledger to reconstruct limited open
state and a cache to bridge hook events that expose different context. The
cache is ephemeral under `/tmp/harriet/`; the persistent decision ledger lives
under `~/.harriet/ledger/`.

### Rule evaluation and actions

Rules describe conditions over classified bands and collected facts. The
evaluator returns action candidates such as `pass`, `inject_nudge`,
`inject_context`, `rewrite`, `stop_veto`, or `deny`. The adapter serializes only
actions supported by its host protocol. Session deduplication avoids repeating
selected actions, while continuation and byte budgets limit repeated
intervention.

Rules are resolved as built-ins, optional global policy, then optional project
overrides. The global file is `~/.harriet/rules.yaml`; it replaces built-ins
unless it begins with `# extends: defaults`. Project policy is `.harriet.yaml`
(preferred) or `rules.yaml` in the active project directory and overlays the
effective policy by rule ID. Codex, Pi, and OpenCode use the same resolver; Pi
and OpenCode integrations should supply `cwd` when the host process directory
is not the project directory. A rule can be removed from the effective set
with a disabled-only `enabled: false` override. `harriet rules`, `harriet log`,
and `harriet lint` expose the loaded policy and recent decisions to operators.

### Observe-only rollout

When observe-only mode is enabled, Harriet still evaluates policy and records
candidate actions, but suppresses enforcement at the decision boundary. The
Codex CLI enables it with `HARRIET_MODE=observe`. The core APIs accept
`observeOnly` directly. This mode helps compare candidate decisions before
activation; it does not prove that production host behavior will match the
simulation.

## Agent execution engine

When embedded as a library, `src/orchestrator.ts` runs an agent loop around a
caller-provided LLM interface and tool registry:

1. The model proposes a goal specification or action.
2. Harriet parses and compiles the bounded goal DSL.
3. Tool arguments are checked against declared metadata before execution.
4. Tool results are validated and converted into canonical facts.
5. Progress, constraints, recovery state and budgets are evaluated outside the
   model.
6. The run ends as `DONE`, `ESCALATED` or `ABORTED`.

The state/event-log modules record transitions, and the recovery controller
selects bounded repair, recovery or escalation behavior. Trace and replay
modules support inspection of deterministic runs without invoking the model.
The optional oMLX adapter uses the OpenAI-compatible HTTP interface and does
not add a runtime package dependency.

This library loop is separate from the host-event policy adapters: installing
a hook does not automatically make an application use the library loop.

## Persistence and audit

The host policy ledger is append-only JSONL, date-sharded, and keyed by host and
session metadata. It supports deduplication and reconstruction of limited
open-state context. It is operational metadata, not a security-grade audit
system: the filesystem owner can edit or delete it, and it is not signed or
tamper-evident. Do not treat it as immutable evidence.

Tests should inject ledger I/O and use temporary files/directories. They must
not read or write a maintainer's real `~/.harriet` data.

## Trust boundaries and limitations

| Boundary | Harriet's responsibility | Outside Harriet's control |
| --- | --- | --- |
| Host event input | Parse supported fields and evaluate known facts. | Whether the host emits complete or truthful context. |
| Policy | Evaluate configured rules deterministically. | Whether policy covers every relevant scenario. |
| Adapter response | Serialize a supported response shape. | Whether the host honors the response or changes its protocol. |
| Tool execution | Validate metadata in the embedded orchestrator loop. | Tools or shell commands invoked outside that loop. |
| Persistence | Append local ledger rows and cache facts. | Filesystem access control, backup, deletion or tampering. |
| User confirmation | Emit a gate/confirmation action when configured. | Host UX and the user's final decision. |

Harriet does not restrict process privileges, network access, or filesystem
operations. It is not a substitute for OS permissions, application sandboxing,
host-native approval mechanisms, secret management, or code review. Integrators
must keep those controls enabled and validate adapter behavior against the
host version they deploy.

## Verification and change discipline

The adapters and core policy engine have focused Vitest suites. For changes to
policy behavior, add tests for a matching case, a non-matching case, missing or
malformed facts, and the relevant budget/observe-only behavior. For adapter
changes, assert the serialized host response and verify unsupported fields are
not emitted. Update the matching specification and
[`SPEC-ISSUES.md`](specs/SPEC-ISSUES.md) where the change resolves a recorded
gap.

Run from the repository root:

```bash
npm test
npm run typecheck
make build
```
