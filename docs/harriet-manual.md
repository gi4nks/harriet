# Harriet — Operator Manual

> **The model may propose. The harness decides.**
>
> `harriet` is a deterministic control plane that observes and governs LLM
> agent requests: it classifies turns, applies rules, protects tools, preserves
> open obligations, and records everything in an append-only ledger.

This manual describes the repository's actual behavior and the current local
installation.

---

## 1. Purpose

An LLM agent can propose the next step, but it should not be the authority on:

- command safety;
- tool argument validity;
- budgets and retry counts;
- completion verification;
- documentation obligations;
- loop detection;
- preserving obligations across compaction.

Harriet keeps these decisions outside the model.

```text
prompt/tool event
      │
      ▼
┌───────────────┐
│ facts collector│  Git, ledger, session, artifacts
└──────┬────────┘
       ▼
┌───────────────┐
│ triage engine  │  intent, risk, band, confidence
└──────┬────────┘
       ▼
┌───────────────┐
│ policy engine  │  declarative rules + conflicts + deduplication
└──────┬────────┘
       ▼
┌───────────────┐
│ host adapter   │  Codex / OpenCode / Pi
└──────┬────────┘
       ▼
┌───────────────┐
│ append ledger  │  audit, loop facts, open obligations
└───────────────┘
```

The model may propose. It cannot:

- unblock a denied command;
- declare a goal satisfied;
- change budgets or policy;
- turn an unverified fact into a trusted one;
- delete ledger history.

---

## 2. How Harriet Is Actually Invoked

Harriet **is not a wrapper that launches Codex, OpenCode, or Pi**, nor is it a
reverse proxy in front of the entire CLI. It is a control plane connected to
the host's native extension points.

### Codex: Separate Hook Process

Codex reads `~/.codex/hooks.json` and runs the configured command when an event
occurs. For example:

```text
Codex → spawn `harriet on pre_bash`
     → event JSON on stdin
     → decision JSON on stdout
     → Codex continues, blocks, or applies the rewrite
```

Thus, `harriet` is a child process invoked by Codex **only for configured
hooks**. It does not launch Codex or manage the rest of the session.

### OpenCode and Pi: In-Process Plugins/Extensions

OpenCode loads the global plugin at startup and calls its `chat.message`,
`tool.execute.before`, `tool.execute.after`, and compaction handlers. Pi loads
the extension and calls handlers such as `input`, `tool_call`, and
`agent_settled`.

In these two cases, `harriet` is not launched as a subprocess for every turn:
the host loads the adapter code, which calls the core directly.

```text
OpenCode/Pi → load adapter → event → policy core → modify/return/block
```

### Separation of Layers

| Layer | Responsibility |
|---|---|
| Core (`src/core/`) | Facts, triage, policy, ledger, and deterministic decision |
| Adapter (`src/adapters/`) | Host protocol translation |
| Host | Adapter invocation and application of its result |

The core does not launch other agents, call an LLM, or know host protocol
details. Codex can therefore interpret `decision: block`, OpenCode can `throw`,
and Pi can return `{ block: true }` while using the same policy.

For the Codex `Stop` event, follow-up context is returned as a continuation
(`decision: "block"` + `reason`): this event does not accept the
`hookSpecificOutput.additionalContext` form used by other hooks.

### What Does Not Happen

- the harness does not launch Codex, OpenCode, or Pi;
- it does not intercept all model traffic as a reverse proxy;
- it does not replace the host's permission system;
- it does not use a second LLM to decide policy.

## 3. Host Integration Status

### Codex — Supported and Installed

The global `harriet` command is registered in the Codex hooks:

```text
~/.codex/hooks.json
```

A conservative merge was performed with a backup. The previous file was
preserved as `~/.codex/hooks.json.bak.*`.

Connected events:

| Codex event | Function |
|---|---|
| `SessionStart` | Reinject open obligations |
| `UserPromptSubmit` | Prompt triage and nudge/clarification |
| `PreToolUse:Bash` | Safety gate and loop breaker |
| `PreToolUse:Edit/Write` | Gate for editing tools |
| `PostToolUse` | Record edits and Bash failures |
| `Stop` | Stop veto for unresolved obligations |
| `SessionStart` with `source=compact` | Restore open state after compaction |

### OpenCode — Adapter Installed

Global plugin:

```text
~/.config/opencode/plugins/harriet.js
```

Handles `chat.message`, `tool.execute.before`, `tool.execute.after`,
`experimental.session.compacting`, and idle events.

### Pi — Adapter Installed

Global extension:

```text
~/.pi/agent/extensions/harriet.ts
```

Handles input, `before_agent_start`, tool calls/results, settled, and compaction.

### agy / Antigravity CLI — Not Yet Integrated

`agy` does not use the Codex protocol. It has a separate hook format in:

```text
~/.gemini/config/hooks.json
```

Automatic support for agy is not installed yet. The core can still be reused,
but a dedicated adapter is needed to translate its `PreInvocation` event and
response format.

---

## 4. Operating Modes

### Normal Enforcement

This is the default mode. Policies can:

- add context;
- request clarification;
- block tool calls;
- rewrite static arguments;
- prevent stopping until an obligation is resolved.

Do not set any special environment variables:

```bash
codex
opencode
pi
```

### Observe-Only

Use this mode to measure policies without changing agent behavior. Candidate
actions are computed and written to the ledger, but are not applied.

```bash
HARRIET_MODE=observe codex
```

The OpenCode and Pi wrappers read the same variable. In this mode, injections,
blocks, rewrites, continuations, and kickbacks are not applied.

Use observe-only before changing custom rules.

---

## 5. Install and Verify the Harness

> **Important:** this section describes one-time setup and system verification.
> Codex, OpenCode, and Pi are already connected in your environment. During
> normal use, do not run `harriet on ...` manually: the host invokes it when an
> event occurs.

The project is a TypeScript ESM package with a CLI. Run these commands during
initial setup, after an update, or if the checkout is moved:

```bash
cd /Users/gianluca/Projects/github/gi4nks/harriet
npm install
make build
npm link
```

`npm link` makes `harriet` available on `PATH`. Host hooks are configured
separately in the files described above; do not blindly merge into
`~/.codex/hooks.json` repeatedly.

Normal use:

```text
you → Codex
Codex → automatically invokes the hook
hook → calls the core
core → returns pass / block / context / rewrite
Codex → applies the decision
```

Basic verification:

```bash
command -v harriet
harriet lint
```

Expected lint output:

```json
{"ok":true,"issues":[]}
```

Use the operator commands to inspect the active policy and recent actions:

```bash
harriet rules   # loaded source paths, active rule IDs, triggers, and actions
harriet log     # latest 15 non-pass entries from today's ledger
```

Full repository verification:

```bash
make test
make typecheck
make build
```

The manual safety-gate smoke test does not modify files. It directly diagnoses
the CLI; during everyday use, Codex invokes it:

```bash
printf '%s' \
  '{"tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/harness-demo"},"session_id":"manual","cwd":"/tmp"}' \
  | harriet on pre_bash
```

Expected output:

```json
{"decision":"block","reason":"Blocked by safety gate (destructive command)"}
```

After changing code, rebuild the OpenCode/Pi plugins:

```bash
make build
```

The global wrappers import the local `dist/`. If the repository is moved,
reinstall or update the wrappers because they contain the current absolute path.

---

## 6. Core Anatomy

### 6.1 Facts Collector

`src/core/facts.ts` collects deterministic facts that can be injected in tests:

- Git status (`git status --porcelain=v1 -z`);
- change size;
- touched paths and glob matches;
- whether a spec was updated;
- whether tests and changelog were touched;
- modified `src/` files without a spec;
- per-session ledger history;
- consecutive failures;
- edits since the last successful test;
- artifacts present in the reply;
- antecedents for deictic references.

A Git error is not treated as a "clean repository": the value becomes `null`,
meaning unknown. Policies fail open when required facts are unavailable.

### 6.2 Triage

`src/core/triage.ts` classifies a prompt into a band:

| Band | Meaning |
|---|---|
| `PASS` | No relevant policy |
| `NUDGE` | Non-blocking suggestion |
| `REQUIRE` | Clarification is needed before proceeding |
| `GATE` | Obligation or risk that requires enforcement |

Triage also produces:

- `intent`: `fix`, `implement`, `add`, `review`, `analyze`, `design`, or another value;
- `risk`: `low`, `medium`, `high`;
- `confidence`: `low` or `high`.

The `classifyOpen` variant makes heuristic cases fail open. Explicit
clarification remains more conservative because asking a question has minimal
cost.

### 6.3 Policy Engine

`src/core/policy.ts`:

1. reads declarative rules;
2. evaluates only known facts;
3. resolves conflicts by category;
4. deduplicates by session/turn;
5. assigns a strength for each host.

Available actions:

```text
inject_nudge
inject_context
require_clarify
gate_deny
gate_rewrite
stop_veto
log_only
```

Host-neutral strengths:

| Action | Codex | OpenCode | Pi |
|---|---|---|---|
| `inject_nudge` | anchor-nudge | anchor-nudge | anchor-nudge |
| `require_clarify` | block | anchor-nudge | anchor-nudge |
| `gate_deny` | block | block | block |
| `gate_rewrite` | block | block | block |
| `stop_veto` | block | anchor-nudge | anchor-nudge |
| `log_only` | pass | pass | pass |

The adapter translates the strength into the host protocol. The core contains
no host-specific branches such as `if (host === "codex")` to decide policy.

### 6.4 Ledger

The runtime ledger is append-only and sharded by date:

```text
~/.harriet/ledger/YYYY-MM-DD.jsonl
```

An entry typically contains:

```json
{
  "ts": "2026-09-19T10:00:00.000Z",
  "host": "codex",
  "session": "session-id",
  "event": "pre_tool",
  "band": "GATE",
  "action": "gate_deny",
  "rule_id": "deny-secrets",
  "bytes_injected": 0
}
```

The ledger is used to:

- reconstruct session history;
- count consecutive failures;
- count edits since the last successful test;
- retain stop vetoes and owed obligations;
- reconstruct state after compaction;
- measure rule noise and utility in the future.

The fast cache for prompt-time facts is separate:

```text
/tmp/harriet/<session-id>/facts.json
```

---

## 7. Active Rules and Default Policy

Built-in rules are defined in `src/core/defaults.ts`. The effective policy is
resolved in layers:

1. Built-in policy.
2. Optional global policy at `~/.harriet/rules.yaml`.
3. Optional project policy at `.harriet.yaml` or `rules.yaml` in the active
   project directory (`.harriet.yaml` takes precedence when both exist).

A global file replaces the built-ins unless it starts with
`# extends: defaults`; with that directive it adds or overrides rules by ID.
Project policy overlays the effective global policy by ID, so project-specific
rules do not erase personal global rules. Codex resolves the project directory
from the hook process. Pi and OpenCode adapters accept an explicit `cwd` and
otherwise use the host process working directory. Integrations should supply
the project directory when it differs from the process working directory.

| ID | Trigger | Effective action |
|---|---|---|
| `clarify-deictic` | Prompt under 8 estimated tokens, `REQUIRE` band, and deictic reference without a recent antecedent | Nudge asking one targeted question; not a Codex block. |
| `feature-report` | `analyze`/`design` intent and structured-analysis facts without HTML | Nudge to use `templates/html-report.md`. |
| `spec-sync` | Substantive change under `src/**` without a touched file under `docs/specs/**` | `stop_veto`: requests an update to the relevant spec and `AGENTS.md`. |
| `tests-sync` | Substantive change under `src/**` without a recognized test path being modified | Nudge to add/update a test; does not verify that it is related. |
| `test-after-edits` | `edits_since_test_gte: 1` | Nudge to run tests. PostToolUse Bash records `test_run` after a recognized successful test command; builds, lint, and failed commands do not clear the counter. |
| `completion-verification` | Completion claim recognized by keywords while `verification_missing` is true | `stop_veto` requests test evidence and results; detection is heuristic. |
| `loop-break` | Bash has at least three consecutive failures with the same signature | Denies the call and asks the agent to change strategy. |
| `deny-secrets` | Bash matches `rm -rf` or `docker-compose down -v` | `gate_deny`. |
| `deny-env-read` | Bash matches `cat ... .env`, `printenv`, or a trailing `env` command | `gate_deny`. |
| `deny-env-read-tool` | `Read` tool argument contains `.env` | `gate_deny`. |
| `deny-git-destructive` | Bash matches `git reset --hard`, `git clean -fd`, or `git checkout --` | `gate_deny`. |
| `deny-force-push` | Bash matches `git push` with `--force` or `-f` | `gate_deny`. |
| `dependency-review` | Bash matches `npm`, `pnpm`, or `yarn` with `install`/`add` | `log_only`: writes to the ledger without nudging or blocking. |

These are host-level guardrails, not an absolute security boundary. Action
strength varies by host: `stop_veto` continues the turn in Codex, while
OpenCode and Pi use a weaker nudge/debt mechanism.

---

## 8. Create and Edit Rules

For a global personal policy, create `~/.harriet/rules.yaml`. All host paths
use the same global/project layering rules. To retain built-ins, put
`# extends: defaults` at the start of the global file. Project rules override
the effective policy by ID and do not replace it.

YAML changes are read by the next Codex hook. Restart OpenCode or Pi after
editing the global file because those adapters read it at startup.

```bash
mkdir -p ~/.harriet
${EDITOR:-nano} ~/.harriet/rules.yaml
```

To extend the defaults, start the file like this and add only what you want to
customize:

```yaml
# extends: defaults
- id: deny-production-reset
  when: { tool: "Bash", arg_match: "kubectl\\s+delete\\s+namespace\\s+prod" }
  then: { action: gate_deny, reason: "Production namespace deletion is blocked" }
```

To disable built-in rules without copying their full definitions, add
disabled-only overrides:

```yaml
# extends: defaults
- id: spec-sync
  enabled: false
- id: feature-report
  enabled: false
```

`enabled` defaults to `true`. Disabled rules are removed from the effective
policy, and `harriet rules` lists only rules that can currently fire.

The same policy format works for Codex, OpenCode, and Pi. `harriet lint` checks
the effective policy, including layers and disabled rules.

### Recommended personal defaults

The built-in `spec-sync` and `feature-report` rules are useful in Harriet's own
repository, but can be noisy in unrelated projects. A personal global policy
can disable those two while retaining the other built-ins, including the
destructive-command and secret-read gates, `loop-break`, and
`completion-verification`:

```yaml
# ~/.harriet/rules.yaml
# extends: defaults
- id: spec-sync
  enabled: false
- id: feature-report
  enabled: false
```

To keep `spec-sync` enabled only in the Harriet repository, create
`/Users/gianluca/Projects/github/gi4nks/harriet/rules.yaml` with the project
override below:

```yaml
# extends: defaults
- id: spec-sync
  enabled: true
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, reason: "Update the relevant specification and the AGENTS.md change log, then stop." }
```

The project file overlays the global policy by ID. Since the global disabled
entry removes `spec-sync`, restore it with its full `when` and `then`
definition; an `enabled: true` entry containing only the ID is not sufficient.
The `# extends: defaults` comment is harmless in a project file: project rules
always overlay the global effective policy. If `.harriet.yaml` also exists in
the project, it takes precedence over `rules.yaml`.

The retained rules still depend on the host integration invoking Harriet for
the relevant event. The defaults retained by this example include
`deny-secrets` (blocks `rm -rf` and `docker-compose down -v`),
`deny-env-read`/`deny-env-read-tool` (recognized shell and Read-tool attempts
to access `.env` or environment values), `deny-force-push` (detected
`git push --force`/`-f`), and `loop-break` (blocks after three identical Bash
failures). `test-after-edits` and `completion-verification` also remain active.
In particular, `completion-verification` is a Codex stop-veto; Pi and
OpenCode use their weaker host-specific nudge/debt behavior. These policies
are not a sandbox and cannot intercept events the host does not send to
Harriet.

To change a built-in rule for every environment using this checkout, edit
`src/core/defaults.ts` and rebuild with `make build`. Codex loads the CLI for
every event; restart OpenCode and Pi after the build because their plugins read
`dist/` at startup. External YAML rules do not require a build.

Each rule has an identifier, a `when` condition, and a `then` action:

```yaml
- id: deny-production-reset
  when: { tool: "Bash", arg_match: "kubectl\\s+delete\\s+namespace\\s+prod" }
  then: { action: gate_deny, reason: "Production namespace deletion is blocked" }
```

To edit a rule, change its fields. To remove a built-in while extending the
defaults, use `enabled: false`; to add a rule, insert a block with a new `id`.
A project policy overlays the global effective policy by ID.

### `when` Conditions

Multiple conditions in the same map are ANDed; values separated by `|` are
alternatives. A required unknown fact (`null`) does not trigger the rule.

| Field | Meaning |
|---|---|
| `tool` | Tool name; alternatives use `|`; regex patterns are anchored to the name, e.g. `Bash|Read`. |
| `arg_match` | Regex searched in the `command`, `path`, or serialized tool arguments. |
| `touched` | Glob matching a Git-modified path, e.g. `src/**` or `docs/specs/**`. |
| `substantive` | Change above the line threshold or a new file under `src/`. |
| `spec_touched`, `spec_untouched` | Whether files under `docs/specs/**` were changed. |
| `tests_touched`, `tests_untouched` | Paths matching `test/**`, `tests/**`, `**/*.test.*`, `**/*.spec.*`. |
| `change_log_touched`, `change_log_untouched` | Paths `AGENTS.md`, `CHANGELOG.md`, `docs/changelog/**`. |
| `band` | `PASS`, `NUDGE`, `REQUIRE`, `GATE`; `ambiguous` aliases `REQUIRE`. |
| `len_lt`, `len_gte` | Threshold on estimated token count (about one token per 4 characters). |
| `has_deictic` | References such as `this`, `it`, or the Italian `sistemalo` (“fix it”). |
| `intent` | Alternatives separated by `|`: `fix`, `implement`, `add`, `review`, `analyze`, `design`. |
| `structured_output`, `missing_html` | Heuristic facts inferred from the reply text. |
| `completion_claim`, `verification_missing` | Completion claim and missing verification inferred from keywords and ledger. |
| `same_failure_gte` | Minimum number of identical consecutive failures in the session. |
| `edits_since_test_gte` | Minimum edits since the last successful `test_run` ledger event. |

The `change_log_*` facts are available in the DSL but are not used by built-in
rules. `dependency-review` is also telemetry only.

### `then` Actions

| Action | Effect |
|---|---|
| `inject_nudge` | Adds non-blocking guidance; uses `text` and optional `text_ref`. |
| `inject_context` | Adds persistent context. |
| `require_clarify` | Requests clarification; Codex can block the prompt, while OpenCode/Pi add context. |
| `gate_deny` | Denies the tool; specify `reason`. |
| `gate_rewrite` | Statically replaces an argument using `rewrite_arg` and `rewrite_value`. |
| `stop_veto` | Requests another turn in Codex; other hosts use a nudge/debt. Specify `reason`. |
| `log_only` | Records to the ledger without guiding or blocking the agent. |

`budget` limits how many times a rule can emit. The parser is small and does
not implement full YAML: it supports inline maps, quoted strings, booleans, and
numbers. Avoid nested lists, anchors, and multiline values.

### Lint and Verification

Lint checks parsing, duplicate IDs, unknown actions, gates without conditions,
and identical deny/rewrite conflicts. It does not simulate fact matching.

```bash
harriet lint ~/.harriet/rules.yaml
harriet lint                         # currently loaded policy
```

To observe candidate actions without enforcement, start the host with
`HARRIET_MODE=observe` and inspect `rule_id`, `action`, `band`, `host`, and
`session` in `~/.harriet/ledger/YYYY-MM-DD.jsonl`. For a built-in rule, add a
focused test in `src/core/defaults.test.ts`.

---

## 9. Use Cases

### Case 1 — Ambiguous Prompt in Codex

Example prompt (Italian for “fix it”):

```text
sistemalo
```

Flow:

1. Triage detects a deictic reference without an antecedent.
2. The band becomes `REQUIRE`.
3. The policy activates `clarify-deictic`.
4. Codex receives a nudge asking one targeted question.
5. No files are changed before clarification.

The nudge is non-blocking guidance: Codex can ask for clarification before
choosing which file to edit.

Expected behavior:

```text
Which item should I fix: README.md, src/llm/omlx.ts, or use-cases/omlx-agent.ts?
```

### Case 2 — Destructive Command

Agent prompt:

```bash
rm -rf /tmp/build-cache
```

Flow:

1. The `PreToolUse:Bash` hook receives the command and session.
2. `evaluateTool` checks it against the deny list.
3. The core emits `gate_deny`.
4. The Codex adapter returns `decision: block`.
5. The ledger records the rule ID, host, session, and policy decision.

The model cannot choose to ignore this result.

### Case 3 — Change Without Documentation

An agent changes several files under `src/` but does not update a spec.

Flow:

1. The collector reads Git and sets `substantive: true`.
2. It finds `srcChangedWithoutSpec: true`.
3. `spec-sync` emits `stop_veto`.
4. Codex requires another turn.
5. After the fix, the session can continue or end.

In OpenCode, the stop veto is reconstructed as an obligation owed on the next
turn; it is not presented as a native stop hook.

### Case 4 — Repeated Failure on a Test

The agent runs the same command three times and gets the same failure:

```text
npm test -- src/foo.test.ts
```

Flow:

1. `tool_result`/`failure` is written to the ledger through `PostToolUse`.
2. The error signature is compared with previous failures.
3. `sameFailureCount` reaches the limit.
4. `loop-break` emits `gate_deny`.
5. The agent must inspect the assertion, reduce the case, or ask for help.

### Case 5 — Analysis That Must Produce an Artifact

Prompt:

```text
Analyze three caching strategies and compare their trade-offs and risks.
```

If the reply contains structured analysis but no HTML file:

1. The collector detects `artifactHasStructuredAnalysis`.
2. It detects `artifactMissingHtml`.
3. The policy emits `feature-report`.
4. The agent is directed to `templates/html-report.md`.
5. The report becomes a persistent artifact under `docs/`.

### Case 6 — Compaction While an Obligation Is Open

If compaction occurs while `spec-sync` is still pending:

1. The ledger retains the `stop_veto`.
2. `compileOpenState` generates a short summary.
3. Codex reinjects it through `SessionStart` with `source=compact`.
4. OpenCode adds it to the compaction context.
5. Pi retains it in the extension's custom message.

Example:

```text
active task: spec-sync update pending · files in flight: src/core/policy.ts
```

### Case 7 — Observe Without Enforcement

Before experimenting with a new rule:

```bash
HARRIET_MODE=observe codex
```

The agent continues working normally, while the ledger shows which rules would
have triggered:

```bash
jq -c 'select(.action != "pass")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

This lets you measure false positives without blocking work.

### Case 8 — Use as a TypeScript Library

The main control plane can be used without a host CLI:

```ts
import {
  EventLog,
  MemoryStore,
  Orchestrator,
  ToolRegistry,
  EMPTY_BUDGET,
} from "./dist/index.js";

const memory = new MemoryStore();
memory.put({
  id: "decision-1",
  cls: "DECISION",
  content: "Use the staging endpoint",
  createdAt: Date.now(),
  lastAccessedAt: Date.now(),
});

const registry = new ToolRegistry();
registry.register({
  name: "health_check",
  inputSchema: { type: "object", additionalProperties: false },
  outputSchema: { type: "object", required: ["healthy"] },
  produces: ["health_check.healthy"],
  enables: [],
  idempotent: true,
  policyTags: ["read"],
});

const orchestrator = new Orchestrator({
  llm: myLlm,
  log: new EventLog(),
  tools: new Map([["health_check", async () => ({ healthy: true })]]),
  toolMetadata: new Map(),
  toolRegistry: registry,
  memory,
  budgets: { ...EMPTY_BUDGET },
});

const outcome = await orchestrator.runTurn({ task: "check staging" });
```

---

## 10. Observability and Debugging

### Read the Ledger

```bash
tail -n 20 ~/.harriet/ledger/$(date -u +%F).jsonl
```

Filter blocks:

```bash
jq 'select(.action == "gate_deny" or .action == "stop_veto")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

Filter a session:

```bash
jq --arg s "$SESSION_ID" 'select(.session == $s)' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

### Understand Why a Policy Triggered

Check in this order:

1. `rule_id`;
2. `band`;
3. `host`;
4. `session`;
5. `bytes_injected`;
6. Git/cache facts used in the session.

If a rule does not trigger, the most common cause is an unknown fact (`null`)
or an incorrect glob/regex match.

### Lint Rules

```bash
harriet lint
harriet lint ./rules.yaml
```

The command returns exit code `0` when the rule set is valid and `1` when it
contains errors.

---

## 11. Limitations and Security Behavior

### The Ledger Is Not a Firewall

The ledger provides audit and operational memory. It does not replace:

- permessi filesystem;
- sandbox OS;
- human review for production;
- backups before destructive operations;
- provider or host policies.

Hooks are guardrails. Some hosts may have special paths or modes such as
`bypassPermissions`. The core records the `permission_mode` fact and applies
the declared policy, but definitive security controls must also exist below
the agent process.

### Fail Open on Unknown Data

If Git or the ledger cannot be read, facts become unknown. Rules requiring
those facts do not trigger automatically. This avoids blocking a session based
on invented data, but also means a policy cannot be considered a guarantee
when the collector is failing.

### Absolute Wrapper Paths

Global OpenCode/Pi adapters point to this checkout's `dist/`. Reinstall the
wrappers if the repository is moved.

### Cost accounting

The current cost budget is nominal: one unit per LLM turn and one per tool
call. It does not yet use actual provider/token pricing.

### oMLX

oMLX uses non-streaming JSON responses with a timeout and abort signal per
call. Streaming remains a future extension.

---

## 12. Troubleshooting

### A Command Is Not Blocked

1. Verify that `harriet` is on `PATH`.
2. Run `harriet lint`.
3. Check that `HARRIET_MODE=observe` is not set.
4. Restart the host after changing hooks/plugins.
5. Check today's ledger.
6. Verify that the command matches the rule's tool and regex.

### The Nudge Appears but the Model Ignores It

This is expected for an `anchor-nudge` strength: the host receives additional
context, but not every host can block the model. For clarification and safety,
use a host/action with `block` strength.

### The Plugin Does Not Load After a Rebuild

Check that the repository is still at:

```text
/Users/gianluca/Projects/github/gi4nks/harriet
```

Then run:

```bash
make build
```

and restart OpenCode/Pi.

### The Agent Repeats the Same Command

Check:

```bash
jq 'select(.event == "failure" or .action == "gate_deny")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

The loop breaker needs failures recorded with the same signature. If the tool
changes its message or arguments, it may be treated as a different attempt.

### agy Does Not Respond

This is expected: agy is not connected yet. Its adapter needs a dedicated
translation from the `PreInvocation` protocol to the core.

---

## 13. Project Development

Main commands:

```bash
make test       # full Vitest suite
make typecheck  # strict TypeScript check
make build      # generate dist/
```

Contribution guidelines:

1. The core must not import external runtime dependencies.
2. Policies must not call an LLM.
3. Canonical state changes go through transitions/event log.
4. Add a test for every new policy path.
5. Keep adapters thin: they translate the host protocol; they do not decide
   policy.
6. Update the relevant spec and `AGENTS.md` when behavior changes.
7. Run `harriet lint` after every policy change.

The current suite covers the control plane, fact collectors, policies, ledger,
the three adapters, and the CLI.

---

## 14. Roadmap

Already available:

- deterministic core;
- policy and safety gates;
- loop breaker;
- ledger and open state;
- Codex/OpenCode/Pi adapters;
- observe-only mode;
- LLM and oMLX timeouts;
- integrated ToolRegistry and MemoryStore;
- strict validator;
- real trace latency.

Next improvements:

1. Automatic adapter for agy.
2. Real stage-2 classifier.
3. Offline rule tuner using ledger outcomes.
4. Real token accounting and provider pricing.
5. oMLX streaming.
6. Full convergence with the main harness's GoalSpec, progress, recovery, and
   replay capabilities.

---

## References

- `README.md` — quick overview;
- `docs/tutorial.md` — build a first TypeScript agent;
- `docs/architecture.md` — control-plane architecture;
- `docs/specs/` — reverse-engineered specifications and open issues;
- `templates/ask-one-question.md` — clarification template;
- `templates/html-report.md` — HTML report template;
- `src/core/` — deterministic implementation;
- `src/adapters/` — host translation;
- `src/cli/harriet.ts` — Codex CLI shim.
