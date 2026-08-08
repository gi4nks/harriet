# harness — Agent Guidelines

## Panoramica

Deterministic execution control plane per agenti LLM in produzione.
Principio: **The model may propose. The harness decides.** Stato, validazione,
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

- 107 test vitest in 18 file (`npm test`). LLM scriptato (`LlmProposal[]`) nei test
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
