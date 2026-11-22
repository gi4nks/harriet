# Harriet

**Deterministic, cross-host policy guardrails and stateful verification hooks for coding agents.**

> **The model may propose. Harriet decides.**<br>
> Prompt instructions (`CLAUDE.md`, `AGENTS.md`) are probabilistic and fade as context grows or compacts. Harriet moves safety gates, failure loop-breakers, and verification checks out of the prompt and into deterministic lifecycle hooks.

> **Trust boundary:** Harriet is a policy and guardrail layer, not an operating-system, filesystem, or network sandbox. It only acts on events delivered by a configured host integration.

---

## Why Harriet vs. Prompt Rules vs. OS Sandboxes

| Layer | Enforces deterministically? | Tracks state across turns? | Portable across agents? | OS-level isolation? |
|---|:---:|:---:|:---:|:---:|
| **`CLAUDE.md` / `AGENTS.md`** | No (probabilistic) | No | Partial | No |
| **OS / Container Sandbox** | Yes | No | Yes | **Yes** |
| **Harriet Guardrails** | **Yes** | **Yes** (`loop-break`, `test-after-edits`, `completion-verification`) | **Yes** (5 hosts, 1 config) | No (complementary) |

---

## Quickstart in 60 Seconds

Requires **Node.js 18+** (zero third-party runtime dependencies).

```bash
# 1. Build and expose the `harriet` CLI
npm ci && npm run build && npm link

# 2. Initialize a starter `.harriet.yaml` in your project
harriet init --host claude-code

# 3. Verify config, storage, and active presets
harriet doctor

# 4. Dry-run a rule before wiring hooks
harriet eval --tool Bash --cmd "git push --force origin main"
```

Next, wire your host using the ready-made templates in [`docs/examples/`](docs/examples/):
- **Claude Code:** [`docs/examples/claude-code-hooks.json`](docs/examples/claude-code-hooks.json)
- **Codex CLI:** [`docs/examples/codex-hooks.json`](docs/examples/codex-hooks.json) (also at [`docs/codex-hooks.example.json`](docs/codex-hooks.example.json))
- **Antigravity:** [`docs/examples/antigravity-hooks.json`](docs/examples/antigravity-hooks.json)
- **OpenCode:** [`docs/examples/opencode-plugin.ts`](docs/examples/opencode-plugin.ts)
- **Pi:** [`docs/examples/pi-extension.ts`](docs/examples/pi-extension.ts)

---

## Architecture

```mermaid
flowchart LR
    Host[Host Event] --> Adapter[Thin Host Adapter]
    Adapter --> Runtime[Canonical HostRuntime]
    Config[YAML/JSON Config & Presets] --> Runtime
    Runtime --> Facts[Git + Ledger Facts + TTL Cache]
    Facts --> Eval[Triage + Policy + Budgets]
    Eval --> Ledger[XDG JSONL Ledger]
    Eval --> Adapter
    Adapter --> Host
```

- **Zero runtime dependencies** in `src/` — fast hook startup and minimal supply-chain surface.
- **Canonical `HostRuntime`** (`src/runtime/host-runtime.ts`) handles configuration layering, Git/ledger fact collection, TTL/ledger-size cache invalidation, deduplication, UTF-8 byte budgets, and JSONL ledger persistence consistently across hosts.
- **Observe-only mode** (`HARRIET_MODE=observe` or `mode: observe`) records candidate actions without blocking or injecting text so teams can roll out rules safely.

---

## Host Capability Matrix

| Action / Feature | Claude Code | Codex CLI | Antigravity | OpenCode | Pi |
|---|:---:|:---:|:---:|:---:|:---:|
| `gate_deny` / `gate_rewrite` (`PreToolUse`) | Block / Rewrite | Block / Rewrite | Block / Rewrite | Block (throw) / Rewrite | Block / Rewrite |
| `stop_veto` (`Stop` / settled) | Block | Block | Continue | Nudge / Compaction | Follow-up |
| `inject_nudge` / `inject_context` | Context | Context | Context | Message part | Transform / Message |
| `require_clarify` | Nudge | Block | Nudge | Nudge | Nudge |
| Stateful `loop-break` & test verification | Built-in (`HostRuntime`) | Built-in | Built-in (`HostRuntime`) | Built-in (`createOpenCodePlugin`) | Built-in (`createPiExtension`) |

---

## Configurable Presets & Policy Layering

Effective configuration resolves in order:
1. **Selected presets** (`safety` and `verification` active by default)
2. **Global config:** `$HARRIET_CONFIG` → `$HARRIET_CONFIG_DIR` / `$HARRIET_HOME` → `$XDG_CONFIG_HOME/harriet/config.{yaml,json}` → `~/.config/harriet/config.{yaml,json}` (with fallback to legacy `~/.harriet/rules.yaml`)
3. **Project config:** `.harriet.yaml`, `.harriet.yml`, `.harriet.json`, or `rules.yaml`

### Built-in Presets

| Preset | Default? | Rules included |
|---|:---:|---|
| `preset:safety` | **Yes** | `deny-destructive-shell`, `deny-env-read`, `deny-env-read-tool`, `deny-git-destructive`, `deny-force-push`, `dependency-review` |
| `preset:verification` | **Yes** | `loop-break` (3x identical failure, immune to `bypassPermissions`), `test-after-edits`, `completion-verification`, `tests-sync` |
| `preset:spec-driven` | Opt-in | `spec-preflight`, `spec-sync` (for repos tracking behavior specs) |
| `preset:clarify` | Opt-in | `clarify-deictic` (targeted question prompt for ambiguous short requests) |
| `preset:artifacts` | Opt-in | `feature-report` (HTML decision artifact nudge for structured analysis) |

See [`docs/examples/harriet.full.yaml`](docs/examples/harriet.full.yaml) for configurable `paths`, `detection.locales`, `detection.testCommands`, `limits`, `storage`, and custom rules.

---

## CLI Commands

| Command | Purpose |
|---|---|
| `harriet init` | Create starter `.harriet.yaml`/`.harriet.json` and print host wiring instructions |
| `harriet on [--host <host>] <event>` | Hook entrypoint reading event JSON from stdin and writing host JSON to stdout |
| `harriet eval` | Dry-run rules against a simulated tool call or prompt without touching the ledger |
| `harriet doctor` | Inspect Node version, resolved config sources, presets, locales, dirs, and lint health |
| `harriet rules` | Show effective layered policy sources, mode, and active rules |
| `harriet lint [path]` | Strictly validate syntax, schema keys, regexes, and non-commutative rule pairs |
| `harriet log` / `harriet status` | Show the latest non-pass ledger interventions for today |
| `harriet stats` | Summarize today's ledger counts by host, action, and rule ID |

---

## Development & Verification

```bash
npm ci
npm run typecheck
npm test
npm run test:coverage
make build
npm pack --dry-run
```

---

## Versioning & Releases

Harriet follows [Semantic Versioning 2.0.0](https://semver.org/) (`MAJOR.MINOR.PATCH`, with `package.json` and `package-lock.json` kept in sync) and [Conventional Commits](https://www.conventionalcommits.org/):
- `feat` → **minor** bump (`0.1.0` → `0.2.0`)
- `fix`, `perf`, `revert` → **patch** bump (`0.1.0` → `0.1.1`)
- `!` or a `BREAKING CHANGE:` footer → **major** bump (`1.0.0` → `2.0.0`)
- CI checks Conventional Commit formatting on PR titles and pushed commits via `npm run commits:check`.

Release workflow commands:
- **Bootstrap initial baseline tag** (first release from a clean commit with no `v*` tag yet): `npm run release:bootstrap` (`make release-bootstrap`)
- **Preview next SemVer bump** (read-only): `npm run release:dry-run` (`make release-dry-run`)
- **Apply release locally** (clean worktree required; bumps manifests + `CHANGELOG.md`, commits, creates annotated `vX.Y.Z` tag): `npm run release:apply` (`make release-apply`)
- **Preview extracted release notes**: `npm run release:notes -- vX.Y.Z` (`make release-notes`)

In GitHub Actions, run **Release** from the `main` branch. The default `auto` mode creates the first baseline tag when none exists, then calculates the next SemVer from Conventional Commits on later runs. You can also choose `bootstrap` or `release` explicitly. The workflow runs audit, coverage, typecheck, release tests, and build before preparing the version, then pushes the release commit/tag and publishes a GitHub Release with the `.tgz` tarball and `.sha256` checksum. Pushing a valid `vX.Y.Z` tag directly still runs the release build. npm publishing stays manual/explicit.

## Documentation

- [Harriet Handbook](docs/handbook.md) — complete operator and developer guide
- [Behavior Specifications](docs/specs/SPEC-INDEX.md) — implementation-linked contracts and Given/When/Then criteria
- [Security Policy](SECURITY.md) — trust boundaries and vulnerability reporting
- [Contributing](CONTRIBUTING.md) — workflow and quality requirements

## License

MIT — see [LICENSE](LICENSE).
