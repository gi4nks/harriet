# Harriet — Agent Guidelines

## Panoramica

Layer deterministico di esecuzione e policy per agenti LLM.
Principio: **The model may propose. Harriet decides.** Stato, validazione,
progresso, budget e recovery vivono fuori dal modello: nessuna chiamata LLM nei
percorsi deterministici. Documentazione: `docs/architecture.md`, `docs/tutorial.md`,
`docs/user-manual.md`.

## Stack & Comandi

- TypeScript ESM (`"type": "module"`, `tsconfig` strict), **zero dipendenze runtime**.
- `make test` (vitest), `make typecheck` (tsc --noEmit), `make build` (tsc → dist/).
- Demo: `make demo` (flight-booking), `make demo-linkedin`, `make demo-greenhouse`,
  `make demo-omlx` (richiede oMLX su localhost:8010/v1 con `OMLX_API_KEY`).

## Architettura (`src/`)

- `state/` — ExecutionState immutabile via transizioni + EventLog append-only.
- `dsl/` — GoalSpec → predicati puri `(state) => boolean`; errori strutturati → REPAIR.
- `progress/` — `P_t` = wΔgoal + w·IG + w·novelty + w·expected − w·regression − w·repetition − w·error.
- `tools/` — ToolMetadata (input/outputSchema, produces/enables, retryPolicy) + validator.
- `recovery/` — BudgetManager + RecoveryController (REPAIR/RECOVER/ESCALATE/ABORT/DONE).
- `escalation/` — UserRequestIntent + factory (incluse terminali: budget/loop/no-action/impossible).
- `context/` — compileContext con TokenBudget. `memory/` — MemoryStore + retention.
- `observability/` — TraceRecorder (fasi complete nel loop) + replay senza LLM.
- `llm/` — `parse.ts` (parser proposte JSON) + `omlx.ts` (adattatore OpenAI-compatible
  zero-dep per localhost:8010/v1).
- `orchestrator.ts` — `runTurn`: budget → LLM propone → valida input/output → esegue
  (retry + deadline) → soddisfa goal/constraint → progresso → decide.

## Invarianti (critici)

1. **Zero dipendenze runtime** in `src/`. Niente import esterni (solo Node builtin/fetch).
2. **Nessuna chiamata LLM** in progress/recovery/escalation/validazione — tutto deterministico.
3. Transizioni di stato SEMPRE via StateManager + EventLog (immutabilità + audit).
4. Il modello non può marcare goal come soddisfatti, cambiare budget o riscrivere fatti.
5. Fact da tool = `VERIFIED`; input utente = `EXPLICIT`.
6. Budget enforce dal harness: turns/toolCalls/repair/recovery/wallTime/sameFailure;
   `estimatedCostRemaining` è contabilità nominale (1 unità per turno/chiamata).
7. Fallback fact key senza `produces`: `${tool}.result` — MAI chiavi di dominio (es. "flights").
8. `reply` ripetuto per `sameFailureLimit` turni consecutivi → ESCALATED `NO_ACTION`.
9. Constraints auto-satisfied dal harness (fact/value match) PRIMA della valutazione
   dei predicati.

## Testing

- 314 test Vitest in 31 file (`npm test`, verificati 2026-10-18). LLM scriptato (`LlmProposal[]`) nei test
  orchestrator; `fetch` mockato nei test llm.
- Aggiungi un test per ogni nuovo policy path. `npx tsc --noEmit` pulito.

## Stato (2026-08-08)

- Hardening completo: escalation strutturata, wall-time + cost enforcement, constraints
  wiring, trace per fase, no-op detection, fallback fact generico, adattatore oMLX.
- Aperti: adapter per OpenAI/Anthropic non necessari (oMLX/Ollama coprono il self-hosted);
  pricing reale non modellato; `USER_RESPONSE` (resume post-escalation) non ancora wired
  nel loop; constraints esposti solo da deps (non da input utente).

## Spec-Driven Development (2026-08-08)

- Baseline specs in `docs/specs/` — `SPEC-INDEX.md` (registry + cluster map),
  `SPEC-ISSUES.md` (cross-cutting discrepancies), `_TEMPLATE.md`.
- **SPEC-001…012** = baseline reverse-engineered from code (harness as it is
  today; regression targets). Same format as lens (`path:line` evidence, ≥3 GWT
  per spec, §9 open questions — never invent behavior).
- harness è l'ENGINE: le specs di lens (SPEC-101…107) descrivono i target di
  integrazione; le specs di harness descrivono il motore stesso. Niente target
  specs qui.
- Quando cambi comportamento: aggiorna la spec pertinente (status + GWT) e le
  entry SPEC-ISSUES; quando un fix atterra, marca l'issue fixed con la data.

## Change Log

| Data | Cosa |
|------|------|
| 2026-08-08 | Hardening: escalation terminali strutturate, enforcement wall-time/cost, constraints auto-satisfy, trace completo, no-op detection, fallback `${tool}.result`, adattatore oMLX localhost, AGENTS.md |
| 2026-08-08 | Baseline specs SPEC-001…012 + SPEC-INDEX + SPEC-ISSUES (9 issues: LlmProposal type location, trace latency hard-coded 0, goal-spec re-proposal fixed, wall-time in-flight gap, cost nominale, ToolRegistry non wired, validator unknown-type pass, MemoryStore non wired, oMLX senza timeout) |
| 2026-08-08 | Fix: goal+progress context projection (root cause del goal_spec ripetuto — live finding) + goal_spec ridondante → NO_ACTION; dist rebuilt per lens |
| 2026-08-08 | feat: ToolMetadata.policyCheck (policy gate pre-esecuzione), POLICY_VIOLATION escalation + REPAIR budgetato, OrchestratorDeps.onTurn, package consumabile (main/types) |
| 2026-09-17 | feat (Harriet): core triage/policy/ledger/orchestrator, adapter codex/opencode/pi, CLI shim `harriet` (bin + dist), `npm link` su PATH |
| 2026-09-18 | feat Part D UC-1…6: `DEFAULT_RULES_SOURCE` (clarify-deictic, feature-report, spec-sync, loop-break, deny-secrets/env), `templates/`, alias banda `ambiguous`, dedupe session-scoped (`emittedFromHistory`, gate esenti), `ledger.{recordToolResult,compileOpenState,owedFromLedger}`, codex post_compact `openState`, CLI fallback ai default. 292 test |
| 2026-09-18 | feat Part E G-1…6 (parziale E2): confidence triage + `classifyOpen` fail-open + seam `stage2` (`runStage2Budgeted` budget/timeout/fail-open), `harriet lint` (lint.ts, non-commutative), pin-test experimental opencode, tag unico `[harness:<ruleId>]` + cap nudge per-sessione (500B), facts-cache `/tmp/harriet/<sid>/facts.json` (prompt-time senza git, warm a tool-time). Differiti: tuner offline + modello stage-2 reale |
| 2026-09-19 | F1 P0 observe-only: core e adapter calcolano/registrano candidate actions senza enforcement; ledger date-sharded persistente, CLI `HARRIET_MODE=observe`, wiring ledger codex e post-edit observations | TypeScript, Vitest | `src/core/orchestrator.ts`, `src/adapters/{codex,opencode,pi}.ts`, `src/cli/harriet.ts`, `docs/harriet-plan.md` |
| 2026-09-19 | Install locale completato: hook Codex merged con backup, plugin OpenCode e extension Pi installati con import assoluto dal `dist/` locale; smoke test deny safety passato | Node.js, Codex hooks, OpenCode, Pi | `~/.codex/hooks.json`, `~/.config/opencode/plugins/harriet.js`, `~/.pi/agent/extensions/harriet.ts` |
| 2026-09-19 | SPEC-005 riallineata al RecoveryController corrente: DONE prioritario su goal soddisfatti, RECOVER/ESCALATE per regression/stagnation/loop, GWT aggiornati | Markdown, TypeScript | `docs/specs/SPEC-005-recovery-controller.md`, `src/recovery/controller.ts`, `src/recovery/directives.ts`, `AGENTS.md` |
| 2026-09-19 | Refactoring P0: deadline LLM con AbortSignal, timeout oMLX, ToolRegistry autoregistrato, MemoryStore proiettato nel context, validator strict sui type sconosciuti, latency trace reale | TypeScript, Vitest | `src/orchestrator.ts`, `src/llm/omlx.ts`, `src/tools/validator.ts`, `src/memory/memory.ts`, `docs/specs/SPEC-ISSUES.md` |
| 2026-09-19 | Manuale operativo completo: architettura, installazione, regole, casi d'uso, debug e limiti; aggiunto PostToolUse Bash per alimentare il loop breaker Codex | Markdown, Codex hooks | `docs/harriet-manual.{md,html}`, `src/adapters/codex.ts`, `docs/codex-hooks.example.json`, `~/.codex/hooks.json` |
| 2026-09-28 | Policy estesa: test-sync, verifica post-edit e completion claim; deny-list git distruttivo/force-push; DSL con fatti su test, changelog e verifica risposta | TypeScript, YAML policy, Markdown | `src/core/{defaults,policy,facts,triage}.ts`, `README.md` |
| 2026-09-28 | Policy YAML estendibile con `# extends: defaults`: aggiunta regole o override per ID, lint sulla policy risultante; README e manuali allineati | TypeScript, Vitest, Markdown/HTML | `src/core/rule-source.ts`, `src/core/{orchestrator,lint}.ts`, `src/cli/harriet.ts`, `docs/harriet-manual.{md,html}` |
| 2026-09-28 | Fix Codex Stop: contesto di follow-up serializzato come continuazione supportata (`decision:block` + `reason`), con regressione e issue registrata | TypeScript, Vitest | `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-ISSUES.md`, `docs/harriet-manual.{md,html}` |
| 2026-10-07 | Fix `test-after-edits`: PostToolUse Bash registra i test riusciti riconosciuti nel ledger e azzera il debito di verifica | TypeScript, Vitest | `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-ISSUES.md`, `docs/harriet-manual.{md,html}` |
| 2026-10-10 | Fix Codex PostCompact: evita `hookSpecificOutput` non supportato e ripristina il contesto via SessionStart(source=compact); aggiunta SPEC-013 | TypeScript, Vitest, Codex hooks | `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `docs/specs/SPEC-013-codex-hook-protocol.md`, `docs/codex-hooks.example.json` |
| 2026-10-11 | Fix test-after-edits: riconosce target Make con prefisso/suffisso test come `make frontend-test`, evitando il nudge dopo suite superate; README e ISSUE-011 riallineati | TypeScript, Vitest, Codex hooks | `src/adapters/codex.ts`, `src/adapters/codex.test.ts`, `README.md`, `docs/specs/SPEC-ISSUES.md` |

| 2026-10-18 | Rinominato prodotto, package e CLI in Harriet; aggiornati adattatori, storage e guide. |
| 2026-10-18 | Preparato il repository pubblico Gitea: README di progetto completo, architettura riallineata ai moduli reali, esclusi dati di sessione locali. |
