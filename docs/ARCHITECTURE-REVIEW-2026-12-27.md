# Architecture Review — `harriet` (2026-12-27)

Read-only architectural analysis of `harriet` at commit `24c7107` (`24c710739e5d4f0bf585166dbc754bd20a23f083`, 2026-12-24, `chore(release): v1.0.1`, verified via `git log -1`/`git show --stat 24c7107`). The review is derived strictly from the shipped source, configuration, tests, docs, ADRs, and git history. Sections 1–2 below are the baseline and ADR-alignment skeleton; Sections 3–7 (Architecture Map, Verified Strengths, Issues/Technical Debt, Improvement Opportunities, Verification) are populated by subsequent tasks.

## 1. Scope & Method

### 1.1 Evidence rule

- **Verified facts** carry an exact `path:line` reference from the working tree or a git object hash from `git log`/`git show`. Baseline commit: `24c7107` (`git show --stat 24c7107` touches `CHANGELOG.md`, `Cargo.lock`, `Cargo.toml` only — 49 insertions, 2 deletions).
- **Inferences** (architectural interpretation, risk ranking, effort/trade-off estimates) are explicitly labeled `[inference]` and never presented as code facts.
- **Read-only constraint**: no application code, tests, `Cargo.toml`/`Cargo.lock`, `.flow.toml`, `CONTEXT.md`, ADRs, or historical `docs/specs/*` are modified; the sole deliverable is this report plus flow-managed `PLAN.md`/`PROGRESS.md` (`git status --short` shows `?? PLAN.md`, `?? PROGRESS.md` at baseline).
- **Style references**: the sibling Lens review `lens/docs/ARCHITECTURE-DEPENDENCY-REPORT.md` (baseline snapshot style: explicit module/LOC counts, `path:line` tables, reconciliation flags) and the Wise review `commons/wise/docs/architecture-review-2026-12-26.md` (baseline-doc inventory + ADR alignment table with aligned / partially violated / obsolete flags). Neither reference document exists inside this repository (verified via `find docs -maxdepth 1` and repository-wide filename lookup); they are style exemplars only, not sources of fact for `harriet`.

### 1.2 Quantitative scope (`wc -l`)

`find src -name '*.rs' | sort | xargs wc -l` yields **18 Rust modules, 4,287 LOC** in a single crate (`Cargo.toml:1-17`, `src/lib.rs:1`, `src/main.rs:160`). Per-area inventory:

| Area | Modules | LOC | Primary responsibility (verified) |
|---|---|---|---|
| `src/config/` | `mod.rs` (3), `paths.rs` (139), `presets.rs` (280), `schema.rs` (333) | 755 | XDG path resolution, built-in presets, strict layered YAML/JSON schema |
| `src/core/` | `facts.rs` (504), `ledger.rs` (327), `lint.rs` (76), `mod.rs` (7), `policy.rs` (868), `rule_test.rs` (127), `test_commands.rs` (41), `triage.rs` (99) | 2,049 | Git facts & globs, append-only ledger, rule evaluation, lint, declarative rule tests, prompt triage |
| `src/runtime/` | `host_runtime.rs` (262), `mod.rs` (1) | 263 | Canonical stateful event pipeline (`process_event`) |
| `src/adapters/` | `mod.rs` (234) | 234 | Host payload parsing / decision serialization + canonical `eval` JSON |
| Root modules | `installer.rs` (405), `main.rs` (580), `lib.rs` (1) | 986 | Hook installer/uninstaller, CLI entry point, crate root |

Additional audited surfaces: `tests/e2e.rs` (1,026 LOC, sole file under `tests/`), `docs/handbook.md` (63 LOC), 12 ADRs in `docs/adr/0001..0012`, 9 specs in `docs/specs/`, 7 files in `docs/examples/`, and `.github/workflows/{ci,release}.yml`. Git history baseline: **101 commits** (`git rev-list --count HEAD`) from initial commit to `24c7107`; the most recent release line (`CHANGELOG.md:7-47`, `git log --oneline -12`) is the 2026-12-24 audit arc covering explainability, ledger versioning, performance boundaries, unbypassable safety, installer shim safety, and fail-closed preset resolution.

### 1.3 Method

1. **Baseline docs & ADRs (Section 2)** — inventory `CONTEXT.md`, `AGENTS.md`, `README.md`, `SECURITY.md`, `CHANGELOG.md`, `.flow.toml`, `.harriet.yaml`, `Makefile`, `Cargo.toml`, and all 12 ADRs; map each ADR to concrete code anchors.
2. **Architecture map (Section 3, later task)** — trace CLI entry (`src/main.rs:35-143,160`), adapter translation (`src/adapters/mod.rs:12,83,162`), canonical runtime (`src/runtime/host_runtime.rs:38`), facts (`src/core/facts.rs:311`), policy/triage (`src/core/policy.rs:286`, `src/core/triage.rs:42`), ledger (`src/core/ledger.rs:52,100,148`), and installer (`src/installer.rs:125,229`).
3. **Strengths, issues, opportunities (Sections 4–6, later tasks)** — verify each claim against `src/**` and `tests/e2e.rs`, with severity, `file:line` evidence, effect, effort, and trade-off.
4. **Verification (Section 7, later task)** — confirm via `git diff --name-only` / `git status --short` that only the report and flow-managed files changed, and that `make check` remains green.

## 2. Context & ADR Alignment Status

### 2.1 Baseline documents

| Document | Verified size / anchors | Role and notable baseline facts |
|---|---|---|
| `CONTEXT.md` | 61 LOC (`CONTEXT.md:1-61`) | Concise repository context under the 100-line / 2000-token cap in `.flow.toml:23-25`; ADR index 0001–0012 (`CONTEXT.md:50-61`); shared-helper reuse rules (`CONTEXT.md:28-37`); 7 domain invariants (`CONTEXT.md:39-45`). |
| `AGENTS.md` | 34 LOC (`AGENTS.md:1-34`) | Agent guidelines: `make` targets, `src/` architecture map, and 4 critical invariants (`AGENTS.md:27-34`) matching `CONTEXT.md:39-42`. |
| `README.md` | 75 LOC (`README.md:1-75`) | Install/quick-start, 14-command CLI table (`README.md:23-37`), rule features, environment overrides, SemVer workflow. |
| `SECURITY.md` | 23 LOC (`SECURITY.md:1-23`) | Trust boundary: deterministic guardrail layer, **not** an OS/filesystem/network sandbox; regex rules are defense-in-depth; ledger/cache files unsigned; private advisory reporting. |
| `CHANGELOG.md` | 102 LOC (`CHANGELOG.md:1-102`) | Keep a Changelog / SemVer; `[Unreleased]` at `CHANGELOG.md:6`, `[1.0.1] (2026-12-24)` at `CHANGELOG.md:8` with flow commit log through `3461d55`. |
| `.flow.toml` | 46 LOC (`.flow.toml:1-46`) | `workflow = "hybrid"`, `profile = "local-fast"`, `verify.gate = "make check"`, auto-branch/no-ff merge, deploy `make install`, `[context]` caps and `src/**`/`tests/**` rules. |
| `.harriet.yaml` | 26 LOC (`.harriet.yaml:1-26`) | `version: 1`, `mode: enforce`, `extends: [safety, verification, spec-driven]`, path classes, `substantiveDiffLines: 20`, limits including `maxContinuations: 1`, `nudgeBudgetBytes: 500`, `factsCacheTtlMs: 3000`. |
| `Makefile` | 85 LOC (`Makefile:1-85`) | `check: fmt lint test` (`Makefile:44`), `cargo clippy --all-targets -- -D warnings` (`Makefile:56`), `cargo test` (`Makefile:51`), `cargo fmt --check` (`Makefile:60`), SemVer bump/release targets. |
| `Cargo.toml` | 17 LOC (`Cargo.toml:1-17`) | `harriet` v1.0.1, `edition = "2021"`; 7 direct deps (`clap`, `owo-colors`, `regex`, `serde`, `serde_json`, `serde_yaml`, `sha2`), `tempfile` dev-dependency; **no HTTP, LLM, or async runtime crates** (corroborates `CONTEXT.md:39`). |

### 2.2 ADR alignment table skeleton (`docs/adr/0001..0012`)

All 12 ADRs have status `Accepted` (`docs/adr/0001-deterministic-policy-core.md:2` through `docs/adr/0012-harriet-performance-boundaries.md:3`). Flags below are **preliminary** baseline anchors; the detailed compliance verdict, partial violations, and documentation drift are adjudicated in Sections 3–5.

| ADR | Decision summary | Primary verified code anchors | Preliminary flag |
|---|---|---|---|
| **ADR-0001** Deterministic Policy Core — zero LLM/network in eval, triage, facts | Pure-Rust deterministic core; no LLM/network | `Cargo.toml:7-14`; `src/core/policy.rs:97,286`; `src/core/triage.rs:42`; `src/core/facts.rs:56,311` | Aligned (dependency + code spot-check; full audit §3–5) |
| **ADR-0002** Strict Config Layering — `deny_unknown_fields`, explicit `extends: []`, `HARRIET_MODE` | Strict YAML/JSON layering with partial overlay and mode override | `src/config/schema.rs:12,99,135,146,173,231`; `src/config/paths.rs:30,70`; `src/config/presets.rs:22,242` | Aligned (spot-check; precedence details §3, §5) |
| **ADR-0003** Fail-Open Hook Protocol — stdout `{}` exit 0, stderr diagnostics | `harriet on` fails open; canonical decision otherwise | `src/main.rs:244-261`; `src/adapters/mod.rs:83,162`; `src/runtime/host_runtime.rs:38` | Aligned (spot-check; adapter edge cases §3, §5) |
| **ADR-0004** Append-Only JSONL Ledger with Pruning and Fact TTL Cache | Day-sharded append-only JSONL, tolerant reads, pruning, TTL facts cache | `src/core/ledger.rs:13,43,52,65,81,148`; `src/core/facts.rs:149,173,269` | Aligned (spot-check; concurrency/corruption §5) |
| **ADR-0005** Safe Installer — Idempotent, Preserves Unrelated User Hooks | Ownership-scoped idempotent merge + atomic writes + shim marker | `src/installer.rs:7,20,54,88,100,125,229`; `src/main.rs:35` | Aligned (spot-check; symlink/atomicity §5) |
| **ADR-0006** Host-Agnostic Core with Canonical Event Pipeline and Adapter Translation | `NormalizedEvent` → `PolicyDecision` core; 5 host adapters | `src/runtime/host_runtime.rs:17,38`; `src/adapters/mod.rs:6,12,83,162`; `src/core/policy.rs:80` | Aligned (spot-check; `updatedInput` parity §5) |
| **ADR-0007** Declarative Rule Testing via `.harriet-tests.yaml` | Suite loader/runner with `expect_band`/`expect_rule`/`expect_rewrite` | `src/core/rule_test.rs:9,33,44,55`; `src/main.rs:35`; `tests/e2e.rs:1` | Aligned (spot-check; coverage gaps §5) |
| **ADR-0008** Deterministic Prompt Triage and Graduated Response Bands | `TurnFacts`, `Band::Pass/Nudge/Block`, open-state compilation | `src/core/triage.rs:5,12,42`; `src/core/policy.rs:286`; `src/runtime/host_runtime.rs:69`; `src/core/ledger.rs:202` | Aligned (spot-check; triage false-positives §5) |
| **ADR-0009** Bounded, Deduplicated Nudges | Per-fact signature dedup, byte budget, continuation cap | `src/core/policy.rs:249,263,286`; `src/config/schema.rs:66`; `src/runtime/host_runtime.rs:75` | Aligned (spot-check; dedup window §5) |
| **ADR-0010** Fail-Closed Config Resolution with Fail-Open Hook Output | Unknown presets error in CLI; `{}` on stderr-diagnosed hook stdout | `src/config/presets.rs:22`; `src/config/schema.rs:173`; `src/main.rs:178,252,327` | Aligned (spot-check; `eval`/`doctor` parity §5) |
| **ADR-0011** Unbypassable Safety Gates and Bounded, Audited Open-State Restoration | `allow_bypass_permissions: false`, UTF-8-safe bounded injection, observe-mode skip + ledger row | `src/config/presets.rs:25,258,277`; `src/adapters/mod.rs:54`; `src/runtime/host_runtime.rs:62,85-115` | Aligned (spot-check; bypass surface §5) |
| **ADR-0012** Deliberate Performance and Consistency Boundaries | Bounded ledger scan/auto-prune, TTL Git facts, cached regexes, command-only `gate_rewrite` | `src/config/schema.rs:66`; `src/core/ledger.rs:100`; `src/core/facts.rs:16-18,56,269`; `src/runtime/host_runtime.rs:48-50`; `src/adapters/mod.rs:131` | Aligned (spot-check; ADR/code drift §5) |
