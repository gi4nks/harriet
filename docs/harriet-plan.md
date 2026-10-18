# Harness Implementation Plan

## Overview

This plan implements the Harriet design from `harriet-design.html`. The harness provides a deterministic context & policy plane around every agent call, wrapping opencode, codex, and pi hosts. One core, three thin adapters. All enforcement is in the core; adapters merely translate.

**Status**: A (A1–A4), B (B1–B2), C1a+C1b-CLI, C2a, C3a, **Part D (UC-1…6)**, **Part E (G-1…6)** e **F1 P0 observe-only** completati in-repo (2026-09-19). E2 resta parziale: tuner loop offline e modello stage-2 reale differiti (v. E2). Install locale completato (2026-09-19): hook Codex merged con backup, plugin OpenCode ed extension Pi installati con import assoluto dal `dist/` locale. Resta solo il publish opzionale di `@gi4nks/harriet-core`; prossimo: F2 advisory nudges.

## Implementation Status

### Stato consolidato (2026-09-28)

- La suite corrente conta 307 test in 31 file; `npm test`, `npm run typecheck` e `harriet lint` passano.
- Le policy YAML possono sostituire i default oppure estenderli con `# extends: defaults`; un ID built-in sovrascrive quella regola mantenendone la posizione. Il lint valida la policy risultante.
- Documentazione operativa corrente: README e `docs/harriet-manual.{md,html}`. Le righe e i checkpoint datati sotto descrivono gli stati storici del piano.

- Verifica baseline storica: `make test` — 153/153 test; `make typecheck` — nessun errore.
- A1 rifattorizzato in due moduli: `src/core/triage.ts` (classificazione **pura**, nessun I/O, `classify(prompt, facts?)`) e `src/core/facts.ts` (collector con **I/O iniettabile** `Io`, `collectTurnFacts`). Export aggiunti a `src/index.ts`.
- Fatti raccolti correttamente: `git status --porcelain=v1 -z` (rinomine e spazi), line-change reali via `git diff --numstat` + `--cached` (binari ignorati), `substantive` = righe ≥ soglia (default 20) **o** nuovo file `src/` untracked; glob reali con `*` (un segmento) e `**` (attraverso le directory).
- Ledger: righe JSON validate (righe non valide e senza `event` scartate), isolamento per `sessionId`, `sameFailureCount` = firme di fallimento consecutive in coda, `editsSinceTest` = edit/write dall'ultimo `test_run` superato (contatori distinti).
- Fallibilità: errore git → fatti repo `null` (unknown, non `0`/`false` fabricati); `replyText` assente → fatti artefatto `null`. GATE/REQUIRE/NUDGE fanno **fail-open a PASS** su fatti sconosciuti (I-3).
- Artefatti basati sulla **reply osservata** (`replyText`), non sul testo del prompt; REQUIRE = deittico corto senza antecedente noto.
- Antecedenti e deittici restano **euristici** (in particolare i clitici italiani → whitelist corta per `fallo`/`dillo` per evitare falsi positivi su `hello`/`cavallo`): vedi G-2.
- Limiti: `classify` non ha ancora un `turnFacts` completo da host reale (adapter P0 fornirà `replyText`, `cwd`, `sessionId`, `ledgerPath`); il GATE valuta ma non blocca — l'enforcement arriva con A2 (policy) e P2 (gate).
- A2 **Policy Engine** (`src/core/policy.ts`, zero deps): `parseRules` (parser YAML hand-rolled con flow-map `{...}`, quote/brace aware, errori strutturati, regole scartate se malformate); `evaluate(band, facts, rules, opts)` → `Action[]`; `ENFORCEMENT` matrix host-neutral (`block`/`anchor-nudge`/`pass`) per azione; `lintRules` (id duplicati, azione sconosciuta, `when` sempre-vero con azione bloccante, coppia non-commutativa deny+rewrite sullo stesso `when`).
- Risoluzione conflitti nel core (single-handler law §6.1): per categoria `tool` e `stop` vince la priorità `gate_deny > gate_rewrite > stop_veto > require_clarify > ...`; `prompt`/`log` si accumulano. `dedupeKey = ruleId|sessionId|turnId` + `emitted` set (once per session/turn).
- Coerenza fail-open: condizione su fatto `null` (unknown) non matcha → nessuna azione; `stop_veto` solo con `substantive`+`src/**` noti; glob riutilizzato da `facts.matchGlob`.
- Verifica A2: `make test` — 173/173 (incluir 20 test policy); `make typecheck` — nessun errore.
- Limiti A2: nessun caricamento reale di `~/.harriet/rules.yaml` (le regole arrivano via `parseRules(source)`; il loader/telemetria P0 è nell'adapter); i conflitti cross-turn e il budget consumption tracking restano al loop/adattatore.
- A3 **Append-Only Ledger** (`src/core/ledger.ts`, zero deps): `appendRow` (crea dir via `LedgerIo` iniettabile, mai sovrascrive), `readRows` (valida righe, scarta malformate/incompleti), `ledgerFilePath` (date UTC `YYYY-MM-DD.jsonl`), `getOutcomeClosure` (join stop_veto ↔ fatti turno successivo → righe `useful|noise` da appendere, idempotente su righe già risolte e per sessione). 12 test. Verifica: `make test` — 185/185; `make typecheck` — nessun errore.
- A4 **Core Orchestration** (`src/core/orchestrator.ts`, zero deps, nessuna LLM call): `runTurn(event, deps)` = classify → evaluate → esecuzione azioni → append righe ledger. Cappa `stop_veto` a `maxContinuations` (default 1) usando `stopContinuations`; se limitato, rimuove il veto e fa **fail-open a PASS**. Restituisce `{band, actions, continuations, rows}`. Ledger via `sink` o `{io,path,now}` (`appendRow`). `rulesSource` malformato → throw prima di ogni azione. 9 test. Verifica: `make test` — 194/194; `make typecheck` — nessun errore.
- B1/B2 **Part B (mapping)** completati (doc, nessun codice): tabella primitivo→host (§5+§2.1) con quirk da quarantenare; matrice enforcement `block|anchor-nudge|pass` per azione/host, allineata a `src/core/policy.ts::ENFORCEMENT`; Appendix A con la "adapter quarantine law" e verifica `grep` che il core non ha `if (host === …)`.
- A2+ **tool gating** e **C1a pre_tool** ora live: `evaluateTool`/`runTool` con `when.tool`/`arg_match`, deny/rewrite, suppression `bypassPermissions`; adapter codex `pre_bash`/`pre_edit` → block/rewrite/pass. Verifica: `make test` — 214/214; `make typecheck` — nessun errore.
- F1 P0 aggiunto: `observeOnly` sopprime enforcement nei tre adapter; il CLI codex usa `HARRIET_MODE=observe` e persiste il ledger date-sharded.
- Refactoring P0 chiuso: deadline LLM con AbortSignal, timeout oMLX, ToolRegistry autoregistrato, MemoryStore nel context, validator strict e latency trace reale. Prossimo step: F2 advisory nudges, stage-2 reale e tuner offline.

## Resume Checkpoint (per ripartire un domani)

> Aprire questo file e leggere questa sezione + `git log`/`git status`. Stato testato salvato anche in agentmemory (ricerca: "harriet-plan harriet").

- **Dove sono**: A ✅, B ✅, C1a+C1b-CLI+C2a+C3a ✅, Part D UC-1…6 ✅, **Part E G-1…6 ✅ (in-repo; E2 parziale)**, **F1 P0 ✅**. G-1 documentato (docs); G-2 confidence+classifyOpen+stage-2 seam (REQUIRE fail-closed, NUDGE fail-open); G-3 `harriet lint` (lint.ts); G-4 pin-test experimental hooks; G-5 tag unico `[harness:<ruleId>]` + cap nudge per-sessione (default 500B); G-6 facts cache `/tmp/harriet/<sid>/facts.json` (prompt-time senza git). F1: `observeOnly` nel core e nei tre adapter, CLI codex via `HARRIET_MODE=observe`, ledger persistente date-sharded. Install locale: Codex hook merged (backup `~/.codex/hooks.json.bak.*`), OpenCode plugin e Pi extension puntano al `dist/` locale. Resta il publish opzionale. Poi F2.
- **Verifica checkpoint storico**: `make test` 304/304, `make typecheck` pulito, `make build` ok (dist/ gitignored). Vedi lo stato consolidato in testa per il dato corrente.
- **File creati (2026-09-18, Part E)**: `src/core/{lint.ts,facts-cache.ts,lint.test.ts,facts-cache.test.ts}`; modificati `triage.ts` (confidence, classifyOpen, stage2 seam), `orchestrator.ts` (classifyOpen + nudge cap), `defaults.ts` (tag rimossi dai text + nudgeBudgetBytes), `codex.ts` (tag unico nel context), `cli` (subcomando lint, collectForEvent con cache warm), `opencode.test/codex.test/triage.test/defaults.test/cli.test`.
- **File creati**: `src/core/{triage,facts,policy,ledger,orchestrator}.ts`, `src/adapters/{codex,opencode,pi}.ts`, `src/cli/harriet.ts` (+ test), `docs/codex-hooks.example.json`. `package.json` ha `bin.harriet`.
- **Nota publish**: il CLI codex NON richiede npm publish (basta `npm link` o path assoluto nel hooks.json); il publish `@gi4nks/harriet-core` serve solo ai plugin in-process opencode/pi.
- **Install (scelto: solo npm link, 2026-09-17)**: `npm link` eseguito → `harriet` su PATH (`~/.local/bin`, reversibile con `npm unlink -g harness`). NON scritti `~/.codex/hooks.json`, plugin opencode, extension pi né `~/.harriet/rules.yaml` (servono OK espliciti). Bug reale trovato via symlink: `main()` non scattava perché `argv[1]`≠`import.meta.url`; fix `realpathSync` nel guard `isMain()`.
- **Prossimo se "andiamo"**: (a) `~/.harriet/rules.yaml` per attivare decisioni reali; (b) con OK `~/.codex/hooks.json` (backup+merge) + `/hooks` trust; (c) **Part D** use case UC-1..6 (non tocca l'host).
- **File core creati** (`src/core/`): `triage.ts` (classify puro), `facts.ts` (collectTurnFacts, matchGlob), `policy.ts` (parseRules/evaluate/lintRules/ENFORCEMENT), `ledger.ts` (appendRow/readRows/getOutcomeClosure/ledgerFilePath/computeOutcome), `orchestrator.ts` (runTurn: classify→evaluate→azioni→appendRow, budget continuazioni I-5). Tutti exportati in `src/index.ts`. Zero deps runtime, nessuna LLM call (invarianti I-1/I-2 rispettate). Part B aggiunta come tabelle + Appendix A dentro questo file.
- **Part C da fare**: impacchettare `@gi4nks/harriet-core` (main/types/exports nel package.json, `make build` → dist), poi un adapter sottile per host (`runTurn` via `collectTurnFacts` + `getOutcomeClosure`), e cablare `hooks.json`/plugin opencode/extension pi. NON toccano le policy.
- **Regole da rispettare**: TS ESM strict zero-deps; nessuna LLM call nei percorsi deterministici; TDD RED→GREEN; niente commit se non richiesto; risposte in italiano concise.
- **Non committato**: `src/core/*` e modifiche a `src/index.ts`/`tsconfig.json`/`package*.json` sono working-tree; nessun `git add`/commit eseguito.
- **Regole da rispettare**: TS ESM strict zero-deps; nessuna LLM call nei percorsi deterministici; TDD RED→GREEN; niente commit se non richiesto; risposte in italiano concise.
- **Non committato** in questa sessione: tutti i `src/core/*` sono untracked; niente `git add`/commit eseguito.

---

## Part A — Core Engine

### Module A1: Triage Engine

**Facts computed (all O(ms), deterministic)**:
- Prompt shape: token count, verb class (fix/implement/add/refactor/review/analyze), presence of deictics ("this", "it", "qui") without antecedent → ambiguity signal
- Repo state: `git status --porcelain` diff size, touched paths, whether touched paths match a spec glob in `docs/specs/`
- Session history: last N ledger rows — repeated failure signatures, count of edits without a test run (sameFailureLimit idea)
- Artifact fingerprints: does the reply contain a structured feature analysis without an attached HTML file? does a substantive change touch `src/` without a matching spec diff?

**Interface**: `classify(prompt: string, facts?: FactInput): { intent, risk, band, facts }` where `band ∈ {PASS, NUDGE, REQUIRE, GATE}` (pure, no I/O). Facts come from `collectTurnFacts(input): CollectedFacts` (bounded Node I/O, injectable `Io`).

**Definition of Done**:
- [x] `src/core/triage.ts` exports pure `classify` function (no I/O)
- [x] `src/core/facts.ts` collector (`collectTurnFacts`) with injectable `Io`
- [x] Token count calculation (using `text-length` heuristic, no external deps)
- [x] Verb/intent class detection (fix/implement/add/review/analyze/design)
- [x] Deictic detection with antecedent check (last 3 turns, heuristic — G-2)
- [x] `git status --porcelain -z` + `--numstat` line-change computation
- [x] Spec glob matching (`*` single-segment, `**` cross-segment) against `docs/specs/**`
- [x] Session history from ledger JSONL (validated, session-isolated, last N rows)
- [x] sameFailureLimit (consecutive failure signatures) + editsSinceTest, distinct
- [x] Artifact fingerprints from observed `replyText` (structured analysis / HTML)
- [x] Fail-open to PASS on unknown facts; git failure → `null` not fabricated clean
- [x] Unit tests: vitest files, 46 core tests covering all bands + collector
- [x] `make typecheck` passes (tsc --noEmit)
- [x] `make test` passes (153/153)

### Module A2: Policy Engine

**Interface**: `evaluate(band: string, facts: TurnFacts): Action[]`.

**Rules live in one declarative file** (`~/.harriet/rules.yaml` or `./rules.yaml` relative to repo root). Shape not final content, but must be parseable.

**Rule template**:
```yaml
- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, obligation: "update docs/specs/SPEC-* + changelog" }
- id: clarify-deictic
  when: { band: ambiguous, len_lt: 8, has_deictic: true }
  then: { action: inject_nudge, text_ref: "templates/ask-one-question.md" }
- id: feature-report
  when: { intent: analyze|design, structured_output: true }
  then: { action: inject_nudge, text_ref: "templates/html-report.md" }
```

**Action vocabulary** (host-neutral): `inject_nudge`, `inject_context` (session-start / post-compact), `require_clarify`, `gate_deny` / `gate_rewrite`, `stop_veto`, `log_only`. Each action carries an `id`, dedupe key (once per session/turn), and per-rule budget. Every action also declares its **enforcement strength per host**: `block` (model never runs / call never executes), `anchor-nudge` (persisted context the model can still ignore), `pass` (host cannot honour this action; log-only fallback).

**Definition of Done**:
- [x] `src/core/policy.ts` exports `evaluate` function
- [x] YAML rule file parser (minimal, hand-rolled — no `js-yaml` dep, quote/brace aware)
- [x] Rule evaluation engine with `when` conditions matching (fail-open on unknown facts)
- [x] Action vocabulary with enforcement strength per host (block/anchor-nudge/pass)
- [x] Dedupe key generation (`ruleId|sessionId|turnId`, `emitted` set for once per session/turn)
- [x] Rule priority / conflict resolution + `lintRules` (duplicate id, unknown action, always-true blocking, non-commutative deny+rewrite)
- [x] `make typecheck` passes
- [x] `make test` for this module passes

**A2+ extension (tool-level gating, UC-4/UC-5)** — added this session: `ToolFacts { tool, args, permission_mode, sameFailureCount, editsSinceTest }`, `evaluateTool(tf, rules, opts)`, and `when.tool` / `when.arg_match` predicates (anchored-regex tool name; regex-or-substring arg match over `command`/`path`). `gate_deny`/`gate_rewrite` share the deterministic category priority (deny > rewrite) via extracted `selectByCategory`; a rewrite carries a static `then.rewrite_arg`/`rewrite_value` patch. Deny is suppressed when `permission_mode === "bypassPermissions"` (reads the host mode as a fact per §5/UC-5 — not an `if(host)`). `evaluate` ignores tool-only rules and `runTool`/`evaluateTool` ignore prompt-only rules (clean seams). 10 new tests.

**Discrepancy vs design sample**: the §4.2 sample uses `when: { band: ambiguous, ... }` but triage emits `PASS|NUDGE|REQUIRE|GATE` (no `ambiguous`). A2 matches `when.band` **exactly** against the classification band; a rule keyed `band: ambiguous` would never fire (recorded for the future SPEC-ISSUES entry). Tests use `band: REQUIRE`.

### Module A3: Append-Only Ledger

**Interface**: JSONL at `~/.harriet/ledger/<date>.jsonl`. One row per event: `{ts, host, session, event, rule_id, band, action, bytes_injected, outcome?}`.

**Feeds**: (a) the triage engine's session-history facts, (b) the offline tuner.

**Outcome closure**: Stop-gate rows are joined with the next turn's facts to label each nudge `useful` (agent complied, diff followed obligation) vs `noise` — this is the tuning signal.

**Definition of Done**:
- [x] `src/core/ledger.ts` exports `appendRow`, `readRows`, `getOutcomeClosure` (+ `ledgerFilePath`, `computeOutcome`) functions
- [x] JSONL format matches spec: `{ts, host, session, event, rule_id, band, action, bytes_injected, outcome?}` (snake_case on disk, asserted)
- [x] Ledger directory creation if missing (via injectable `LedgerIo`)
- [x] Append-only (never overwrite existing rows — tested)
- [x] `getOutcomeClosure` joins stop-gate rows with next turn's facts → `useful|noise`, skips already-resolved rows & other sessions
- [x] Unit tests with ≥ 10 test cases (12)
- [x] `make typecheck` passes
- [x] `make test` for this module passes

**Notes**: I/O injected through `LedgerIo` (defaults to node `fs`), so tests never touch the real `~/.harriet`. Outcome closure follows append-only semantics: it returns follow-up rows to append (with `ts: now` + `outcome`) rather than mutating history. Default classifier resolves spec-flavoured `stop_veto` only (via `rule_id` containing "spec"); a custom `classify` can be injected.

### Module A4: Core Orchestration (turn loop)

**Interface**: `runTurn(event: TurnEvent, deps?: RunTurnDeps): TurnOutcome` — sequences classify → evaluate → action execution → ledger append. `TurnEvent = { prompt, host, session, turnId, facts?, stopContinuations? }`; `RunTurnDeps = { rules? | rulesSource?, budgets?, ledger?, sink? }`; `TurnOutcome = { band, actions, continuations, rows }`.

**Definition of Done**:
- [x] `src/core/orchestrator.ts` exports `runTurn(event, deps)` sequencing classify → evaluate → action execution → ledger append
- [x] Handles PASS (`pass` row), REQUIRE/NUDGE (action rows with `rule_id`/`bytes_injected`), GATE (`stop_veto`)
- [x] Budget enforcement (I-5): caps `stop_veto` at `maxContinuations` (default 1) counting `stopContinuations`; when capped, the veto is dropped and band fails open to PASS
- [x] Fail-open: unknown facts never gate; `rulesSource` parse errors throw before any action
- [x] Ledger wiring: injectable `sink` or `{io,path,now}` via `appendRow`; rows are the exact snake_case `LedgerRecord`
- [x] `make typecheck` passes
- [x] `make test` for this module passes (9 tests)

**Note**: `runTurn` reuses the pure `classify` + `evaluate`; the collector (`collectTurnFacts`) and `getOutcomeClosure` are invoked by the adapters, not here (keeps the loop free of I/O and LLM calls — invariants I-1/I-2). `continuations` is returned so the adapter persists the per-session count.

---

## Part B — Primitives & Host Mapping

B1/B2 sono documentazione derivata dal design (§5 seam table, §4.2 action vocabulary, §2.1 pi). Nessuna modifica di codice; l'unica fonte di verità runtime per le strengths è la costante `ENFORCEMENT` in `src/core/policy.ts`.

### Module B1: Primitive → Host Mapping Table

Mappatura core-action → hook di host (e quirk da **quarantenare** nell'adapter, mai nel core).

| Core action | codex hook | opencode plugin | pi extension | Quirks da quarantenare |
|---|---|---|---|---|
| `inject_nudge` / `require_clarify` (turno utente) | `UserPromptSubmit` → JSON `additionalContext` (stdout plain = developer context); `decision:"block"`/exit 2 per rifiutare il prompt | `"chat.message"` → push di un text `Part` su `output.parts` | `input` (`transform`) + `before_agent_start` (messaggio persistito `customType`) | codex **ignora il `matcher`** su questo evento → filtro nel core; opencode vede le `parts` grezze → **append-only**, mai mutare il testo utente |
| `inject_context` (session start / post-compact) | `SessionStart` matcher `startup\|resume\|clear\|compact` + `additionalContextLimit` (spill a 2500 tok) | `"experimental.chat.system.transform"` → `output.system.push`; oppure `event: session.created` | `session_start` + `before_agent_start` (chaining `systemPrompt`); `resources_discover` | opencode **experimental** → test di pin; codex spill su `hook_outputs/` (restare <2.5k tok o usarlo deliberatamente) |
| `gate_deny` / `gate_rewrite` | `PreToolUse` matcher `Bash\|apply_patch\|Edit\|Write\|mcp__.*`; exit 2 + stderr o JSON deny; `updatedInput` rewrite | `"tool.execute.before"` → mutate `output.args` / **throw** per abortire (deny-only); `"permission.ask"` **DEAD** su 1.18.29 (§2 evidence) dietro flag | `tool_call` → `{block,reason,terminate?}`, `event.input` mutabile con **chaining documentato** | codex: "guardrail, non boundary" (alcuni tool path opt-out); opencode: gira **dopo** la risoluzione permessi → può negare ma non riconvertire in prompt umano; shadowing tool built-in per nome; pi: `terminate` batch-scoped, preflight sequenziale su chiamate parallele |
| `stop_veto` | `Stop`/`SubagentStop`: `decision:"block"+reason` → continuation prompt; `stop_hook_active`; cap re-entry (I-5) | ❌ **nessun** evento stop → ricostruzione: `session.idle` scrive riga "owed", prossimo `chat.message` inietta il debito | `agent_settled` + `ctx.isIdle()` + `pi.sendUserMessage(reason,{deliverAs:"followUp"})` (kickback in-session) | **maggiore asimmetria**: codex blocca davvero, opencode rende solo costoso saltare; pi serve lo stesso budget I-5 condiviso. codex `Stop` richiede JSON valido anche `{}` |
| Compaction protection | `PreCompact` (veto `continue:false`) + `PostCompact` re-inject | `"experimental.session.compacting"` → `output.context.push` o sostituisci `output.prompt` | `session_before_compact` → `{cancel:true}` **oppure** riassunto autoriale; `session_compact` post-hoc | pi aggiunge l'**authorship del riassunto**; entrambi preservano gli obblighi aperti attraverso la perdita di contesto |
| `log_only` / audit | `PostToolUse`, `SessionEnd`, `Interrupt` (teardown 1–3 s: handler banali) | `"tool.execute.after"` + bus `file.edited`, `session.diff`, `session.error` | `tool_result` (patch content/details/isError), `tool_execution_end`, `turn_end` | timeout teardown stretti su codex → niente lavoro pesante alla fine sessione |

**Definition of Done**:
- [x] `docs/harriet-plan.md` include la tabella completa (da §5 + §2.1)
- [x] Ogni core action mappa codex hook, opencode hook e pi extension
- [x] Quirk da quarantenare documentati per ogni mapping
- [x] Verificata contro la matrice primitive→hook del design doc (§5, §2, §2.1)

### Module B2: Enforcement Strength Per Host

Forza di enforcement dichiarata per azione e host (fonte di verità: `ENFORCEMENT` in `src/core/policy.ts`; qui è derivata da §4.2 + UC-1). `block` = modello/call non esegue; `anchor-nudge` = contesto persistito che il modello può ancora ignorare; `pass` = host non può onorare → fallback log-only.

| Action | codex | opencode | pi | Perché |
|---|---|---|---|---|
| `inject_nudge` | anchor-nudge | anchor-nudge | anchor-nudge | contesto additivo, il modello può ignorarlo (I-3) |
| `inject_context` | anchor-nudge | anchor-nudge | anchor-nudge | iniezione di contesto (session-start / post-compact) |
| `require_clarify` | **block** | anchor-nudge | anchor-nudge | UC-1: solo codex può bloccare il prompt con domanda; pi/opencode = append con anchoring |
| `gate_deny` | block | block | block | tutti fermano il tool pre-esecuzione (opencode post-permesso → può solo negare) |
| `gate_rewrite` | block | block | block | `updatedInput` / `args` mutate / `event.input` chaining |
| `stop_veto` | **block** | anchor-nudge | anchor-nudge | §5: codex continuation nativa; pi kickback in-session; opencode deuda al turno successivo |
| `log_only` | pass | pass | pass | solo telemetria |

**Definition of Done**:
- [x] Per ogni azione documentata la strength per host
- [x] codex: block-with-question, `additionalContext`, Stop nativo
- [x] pi: niente block-with-question, messaggio persistito `before_agent_start`, kickback `agent_settled`
- [x] opencode: append-nudge (`chat.message`), `tool.execute.before` deny-only (post-permesso), nessun evento stop
- [x] Riflessa in **Appendix A** (sotto) e coerente con `src/core/policy.ts::ENFORCEMENT`

---

## Part C — Adapters Wiring

### Module C1: codex Adapter (`~/.codex/hooks.json`)

Split into the **in-repo adapter logic** (built + tested now) and the **out-of-repo install** (deferred — touches `~/`, requires publishing `@gi4nks/harriet-core`; needs confirmation).

**C1a — adapter logic, `src/adapters/codex.ts` (DONE, 10 tests)**:
- [x] `handleCodexEvent(event, payload, deps)` translates codex events → core `runTurn` and maps `Action[]` → a `CodexStdout` (`pass`/`context`/`block`/`rewrite`) using `ENFORCEMENT[kind].codex` (block > anchor-nudge > pass precedence).
- [x] `prompt`: benign → pass; short deictic → `require_clarify` → block (codex can force rephrase); NUDGE → `inject_nudge` → additionalContext.
- [x] `stop`: owed `stop_veto` → block(reason); I-5 cap (via `stop_hook_active`/`stopContinuations`) → fail-open pass; no obligation → pass.
- [x] `serializeCodex(out)` → **always valid JSON** on stdout, exit 0 (`{}` for pass; `{decision,reason}`; `{hookSpecificOutput:{additionalContext|updatedInput}}`).
- [x] Zero host-SDK imports (minimal structural `CodexPayload`) — passes strict `make typecheck`.
- [x] `pre_bash`/`pre_edit`: `runTool` + `evaluateTool` → `gate_deny` = block(reason), `gate_rewrite` = updatedInput (static patch), harmless = pass. `permission_mode=bypassPermissions` suppresses deny (fact-based, not host-branch).
- [x] `session_start`/`post_compact` pass — context injection wired at install (C1b).

**C1b — install + wiring (installed locally, 2026-09-19)**:
- [x] CLI shim `src/cli/harriet.ts`: `runCli(argv, stdin, deps)` → stdin JSON → `collectTurnFacts` + `handleCodexEvent` → `serializeCodex`; `main()` reads fd 0 and writes stdout; **never crashes the host** (any throw → `{}` exit 0); `package.json` `bin.harriet`. 5 unit tests + built-binary smoke test (deny `rm -rf` → `decision:block`; `ls` → `{}`).
- [x] Build: `make build` → `dist/cli/harriet.js` (shebang preserved, `dist/` gitignored). No separate npm package strictly needed — hooks can call `node <abs>/dist/cli/harriet.js` or `npm link`.
- [ ] Publish/alias the core as `@gi4nks/harriet-core` (optional: local plugins currently use absolute `dist/` imports; codex CLI works via `npm link`).
- [x] Install `~/.codex/hooks.json` from `docs/codex-hooks.example.json` with backup+merge; existing Herdr `SessionStart` handler preserved.
- [ ] Command runs with session `cwd`; repo policy from `git rev-parse --show-toplevel`.
- [ ] Review hooks once via `/hooks` (trust flow) on the real codex build.
- [ ] `harriet lint` subcommand over `rules.yaml` (uses A2 `lintRules`) — thin wrapper pending.

### Module C2: opencode Adapter (`~/.config/opencode/plugins/harriet.ts`)

> **C2a in-repo — DONE (9 tests)**: `src/adapters/opencode.ts` `createHarriet(deps)` returns `chat.message` (owed-prepend + append-only anchored nudges, originals never mutated), `tool.execute.before` (runTool → throw on deny / `Object.assign` on rewrite), `tool.execute.after`, `experimental.session.compacting` (push obligations), `permission.ask` (inert behind `permissionAskLive`, §2 dead-hook), `event` (`session.idle` → `onIdle`). Structural duck-types (no `@opencode-ai/plugin` import) → strict typecheck clean; policy lives in the core.
> **C2b — installed locally (2026-09-19)**: `~/.config/opencode/plugins/harriet.js` imports the local `dist/` adapter/core, wires `collectTurnFacts`, ledger, owed obligations and `HARRIET_MODE=observe`. Publish remains optional; absolute path must be updated if the repository moves.

**Definition of Done**:
- [ ] Plugin exports `Harriet: Plugin` async function
- [ ] `"chat.message"` handler: extract text from output.parts, call decide({event: "prompt", text, facts}), append nudges as text Parts (`[harness:${nudge.rule}] ${nudge.text}`), never mutate existing parts
- [ ] `"tool.execute.before"` handler: call decide({event: "pre_tool", tool, args, facts}), if deny throw Error(a.reason) — aborts call (deny-only, fires after permission resolution), if rewrite Object.assign(output.args, a.rewrite)
- [ ] `"permission.ask"` handler: behind feature flag HOOK_PERMISSION_ASK_LIVE (default false on 1.18.29), probe so it activates free once upstream wires #7006/PR #19453
- [ ] `"tool.execute.after"` handler: recordToolResult(facts, input.tool, output) — edits-without-tests fact
- [ ] `"experimental.session.compacting"` handler: output.context.push(openObligations(facts)) — survive compaction
- [ ] `event` handler: session.idle → writeOwedObligations(facts) — reconstructed stop-gate
- [ ] HOOK_PERMISSION_ASK_LIVE feature flag, default false
- [ ] Core shipped as `@gi4nks/harriet-core` npm package (same pattern as wise/ant)
- [ ] Plugin hot-loaded at startup from `~/.config/opencode/plugins/` (global) or `.opencode/plugins/` (project)
- [ ] Deps via package.json + bun install at startup
- [ ] `make typecheck` passes
- [ ] `make test` for this module passes

### Module C3: pi Adapter (`~/.pi/agent/extensions/harriet.ts`)

> **C3a in-repo — DONE (10 tests)**: `src/adapters/pi.ts` `registerPiExtension(pi, deps)` binds `input` (transform nudge | continue), `before_agent_start` (persisted `{customType:"vh"}` message), `tool_call` (`{block,reason}` | in-place `e.input` rewrite), `tool_result`, `agent_settled` (I-5-capped `sendUserMessage(...,"followUp")` kickback, guarded by `ctx.isIdle()`), `session_before_compact` (`{compaction}`). Duck-typed `PiApi`/`PiCtx` (no SDK import).
> **C3b — installed locally (2026-09-19)**: `~/.pi/agent/extensions/harriet.ts` imports the local `dist/` adapter/core, wires session-file ledger collection and `HARRIET_MODE=observe`. Publish and richer `ctx.mode`/`hasUI` guards remain optional hardening.

**Definition of Done**:
- [ ] Extension imports `ExtensionAPI` from `@earendil-works/pi-coding-agent`, `decide` from `@gi4nks/harriet-core`
- [ ] `pi.on("input", ...)`: decide({event: "prompt", text: e.text}), if transform return {action: "transform", text: e.text + "\n\n" + a.nudge}, else return {action: "continue"} — pass-by-default (I-3)
- [ ] `pi.on("before_agent_start", ...)`: decide({event: "turn_context", prompt: e.prompt}), if context return {message: {customType: "vh", content: a.context, display: true}} — persisted in session
- [ ] `pi.on("tool_call", ...)`: if not isToolCallEventType("bash", e) return; decide({event: "pre_tool", tool: "bash", args: e.input}), if deny return {block: true, reason: a.reason}, if rewrite Object.assign(e.input, a.rewrite) — pre-exec, chainable
- [ ] `pi.on("tool_result", ...)`: recordToolResult(e)
- [ ] `pi.on("agent_settled", ...)`: const owed = decideStopObligation(ctx.sessionManager) — core, budgeted; if owed && underReentryBudget(I5) await pi.sendUserMessage(owed.reason, {deliverAs: "followUp"})
- [ ] `pi.on("session_before_compact", ...)`: ({ compaction: await coreSummary() }) — obligations survive
- [ ] Extensions live in `~/.pi/agent/extensions/` (global) or `.pi/extensions/` (project, gated by ctx.isProjectTrusted())
- [ ] The agent_settled kickback respects the same I-5 re-entry cap the core enforces for codex — one budget, shared
- [ ] UI-dependent handlers guard on ctx.mode/ctx.hasUI for print/rpc modes
- [ ] Core shipped as `@gi4nks/harriet-core` npm package
- [ ] `make typecheck` passes
- [ ] `make test` for this module passes

---

## Part D — Use Cases

### Module D1: UC-1 — Deictic under-specified request → forced clarification

> **DONE (2026-09-18)**: rule `clarify-deictic` in `DEFAULT_RULES_SOURCE` (`src/core/defaults.ts`), `band: ambiguous` mappata a REQUIRE (stage-2 non wired, alias in `matchWhen`), `inject_nudge` con testo inline ≤500ch + `text_ref` `templates/ask-one-question.md`. Full-flow test (classify→evaluate→adapter) in `src/core/defaults.test.ts`; dedupe per-sessione via `emitted` derivata dal ledger (`emittedFromHistory`, dedupeKey `rule|session`, gate tool esenti). Smoke sul binario: `sistemalo` → additionalContext.

**Definition of Done**:
- [x] Triage rule `clarify-deictic` fires when: band ambiguous ∧ len_lt: 8 ∧ has_deictic: true
- [x] Policy action `inject_nudge` with text_ref: `templates/ask-one-question.md`
- [x] Nudge text: `"[harness:clarify] Ambiguous referent. Ask ONE targeted question (which of: README.md, src/llm/omlx.ts, use-cases/omlx-agent.ts) before editing. Do not assume."`
- [x] Per-host behaviour documented:
  - codex (strongest): can block the prompt outright (decision:"block" + reason, or exit 2) — model never runs on ambiguous input
  - pi (middle): before_agent_start injects the "ask ONE targeted question" context as a persisted message; agent still sees original prompt plus nudge and asks
  - opencode (weakest): chat.message append-nudge only — agent sees prompt + injected instruction and may ignore it
- [x] Deduped once per session by rule id
- [x] Unit test covering the full flow: prompt → triage → policy → injection → agent reply
- [x] `make test` passes for this module

### Module D2: UC-2 — Structured feature analysis → HTML report artifact

> **DONE (2026-09-18)**: rule `feature-report` (`intent: analyze|design` + `structured_output: true`) → `inject_nudge` con `text_ref` `templates/html-report.md` + testo inline breve (I-6). Design honored: harness decide *when*, template decide *how* (file in `templates/`, agent lo legge). Test full-flow.

**Definition of Done**:
- [x] Triage rule `feature-report` fires when: intent: analyze|design ∧ structured_output: true
- [x] Policy action `inject_nudge` with text_ref: `templates/html-report.md`
- [x] Nudge references template by path; agent reads the template itself
- [x] Injection stays short (I-6 ≤ 500 chars); procedure stays versioned in repo
- [x] Design choice documented: harness decides when, template decides how
- [x] Unit test covering the flow
- [x] `make test` passes

### Module D3: UC-3 — Substantive change → architecture/spec doc obligation

> **DONE (2026-09-18)**: rule `spec-sync` (`touched: src/**` ∧ `substantive` ∧ `spec_untouched`) → `stop_veto` con reason SPEC-005 sul path codex (Stop, budget I-5 re-entry); su opencode `session.idle` scrive owed → `chat.message` inietta il debito (append-only). Nuovo `owedFromLedger` in `ledger.ts`. Substantive resta un fact (= diff threshold / untracked src) non una vibe. Test full-flow codex + opencode.

**Definition of Done**:
- [x] Policy rule `spec-sync` fires when: touched: "src/**" ∧ substantive: true ∧ spec_untouched: true
- [x] Action `stop_veto` on codex (native block) with reason: `"Update SPEC-005 status+GWT and the AGENTS.md change log, per repo spec-driven policy, then stop."`
- [x] On codex: Stop gate forces one re-entry (budget I-5 ≤ 1)
- [x] On pi: session.idle writes owed row; next chat.message injects: `"[harness:owed] Previous turn changed src/recovery without spec-sync. Resolve first or say skip-owed explicitly."`
- [x] On opencode: session.idle wrote owed row; next chat.message injects same debt notice
- [x] "Substantive" is a fact, not a vibe: diff hunks > threshold or new exported symbol
- [x] AGENTS.md change log auto-updated (or rule obligates it)
- [x] Unit test covering the full flow on codex and opencode paths
- [x] `make test` passes

### Module D4: UC-4 — Loop stagnation → budgeted escalation

> **DONE (2026-09-18)**: `recordToolResult` in `ledger.ts` tallies `failure`+signature (event `tool_result` per `editsSinceTest`); `collectTurnFacts`→`sameFailureCount`; rule `loop-break` (`tool: Bash` + `same_failure_gte: 3`, budget = `sameFailureLimit`) → `gate_deny` col messaggio escalation. Gate tool non dedupate per-sessione (ogni call è enforce). Test col tally reale.

**Definition of Done**:
- [x] PostToolUse / tool.execute.after tallies failure signature in ledger
- [x] At sameFailureLimit=3: inject on next PreToolUse(Bash) deny-with-reason: `"3× identical failure. Switch strategy: read the failing assertion, reproduce minimally, or escalate to the user. Re-running is denied (budget)."`
- [x] Direct port of BudgetManager/RecoveryController semantics (turns, sameFailure, ESCALATE) from src/recovery/ onto the interactive loop
- [x] Host-side enforcement — the conversation's own agent never decides whether it's looping
- [x] Unit test
- [x] `make test` passes

### Module D5: UC-5 — Secrets & prod safety gate

> **DONE (2026-09-18)**: default deny-list in `DEFAULT_RULES_SOURCE`: `deny-secrets` (`rm -rf`, `docker-compose down -v`), `deny-env-read` (`cat .env`/printenv/env), `deny-env-read-tool` (Read su `.env`). `bypassPermissions` già sopprime le gate in `evaluateTool` (host mode letto come fact). Boundary honesty documented in design: tool hooks = guardrail, non enforcement boundary. Test per ognuna + bypass.

> **DONE (2026-09-28)**: policy estesa con `tests-sync` (source sostanziale senza test toccati), `test-after-edits` (edit dopo l'ultimo test passato), `completion-verification` (claim di completamento senza verifica), `deny-git-destructive`, `deny-force-push` e `dependency-review` (audit `npm`/`pnpm`/`yarn`). Il DSL espone inoltre `tests_touched`, `tests_untouched`, `change_log_touched`, `change_log_untouched`, `completion_claim` e `verification_missing`; i fatti sconosciuti restano fail-open.

**Definition of Done**:
- [x] PreToolUse(Bash) / tool.execute.before: regex deny-list (`rm -rf` on data dirs, `docker-compose down -v`, reading .env into prompt context, ssh writes to remote-host without prior backup marker)
- [x] User's standing rules from memory (e.g. the Scriba-DB rule from the monorepo AGENTS.md, promoted from advisory to gate)
- [x] Boundary honesty: codex itself warns tool hooks are "a useful guardrail, not a complete enforcement boundary"; specialized tool paths may opt out
- [x] Host-native permission modes (permission_mode ∈ default|plan|acceptEdits|dontAsk|bypassPermissions) read as facts — suppress deny-gates that bypassPermissions already moots
- [x] Unit test
- [x] `make test` passes

### Module D6: UC-6 — Compaction survival of open obligations

> **DONE (2026-09-18)**: `compileOpenState` in `ledger.ts` rende `active task · owed · files in flight` dal ledger, cap ≤2.5k; codex `post_compact` ora inietta `openState` (context); opencode `compacting` già pusha `openObligations`; `owedFromLedger` riemerge le obligation. Puro bookkeeping (I-2), nessuna chiamata LLM. Test su rendering + bound + adapter.

**Definition of Done**:
- [x] codex PostCompact / opencode experimental.session.compacting: re-injects the ledger-derived open state
- [x] Re-injection in ≤ 2.5k tokens: `"active task: SPEC-005 update pending · decisions: wall-time 600s for self-hosted latency · files in flight: src/llm/omlx.ts · owed: none"`
- [x] The quiet killer of vibe sessions is post-compaction amnesia; the ledger makes it recoverable without any model effort — pure bookkeeping (I-2)
- [x] Unit test
- [x] `make test` passes

---

## Part E — Gaps & Risks

> **STATO (2026-09-18)**: E1 ✅ (docs), E2 ✅* (confidence+classifyOpen+stage-2 seam; tuner offline e modello stage-2 reale differiti, v. nota), E3 ✅ (lint subcommand), E4 ✅ (pin-test), E5 ✅ (single-tag + cap), E6 ✅ (facts cache; "≲300ms" coperto dal pin no-git-at-prompt).

### Module E1: Gap G-1 — No stop-veto in opencode

> **DONE (2026-09-18, docs only)**: divergence documentata — codex può forzare "un passaggio in più sui test falliti" (Stop hook → block/reason); opencode NON può (nessun trigger equivalente): il debito viene reso visibilmente costoso via `session.idle` → owed → `chat.message` (append-only). Design decision: accepted & documented, non nascosto. Nessuna modifica di codice.

**Definition of Done**:
- [x] Documented divergence: codex can force "run one more pass over the failing tests"; opencode can only make skipping visibly expensive
- [x] Design decision recorded: accepted, documented, not hidden
- [x] In `docs/harriet-plan.md` under Section E, G-1 entry marked as resolved (documented, not fixed)
- [x] No code change required, only documentation

### Module E2: Gap G-2 — Heuristic brittleness

> **DONE \*** (2026-09-18): `confidence` (low/high) in `ClassificationResult` (explicit deictic/whitelist → high; suffix-only clitic → low; PASS/GATE → high; NUDGE deterministic → high). `classifyOpen` con `failOpenBands` (default NUDGE) → low → PASS; REQUIRE resta fail-closed (la clarifica ha costo ~zero, decisione documentata) e diventa arbitrato dal seam `stage2` (sync `Stage2Sync` in classifyOpen + async `runStage2Budgeted`: ≤1 call, 30s timeout, throw→null fail-open) quando un resolver è plugged. **Differiti (fuori scope in-repo)**: modello stage-2 reale (richiede provider/config) e tuner loop offline (tooling, nessun runtime) — per "prima tabella sbagliata / built for diffing" c'è il `harriet lint` (E3).
- [x] Pass-by-default (I-3) mitigates: silence is correct output for ~80-90% of turns
- [x] Band confidence scored in triage output (low confidence → PASS open)
- [x] Stage-2 tiny-model classifier budgeted: 1 call / ambiguous turn, 30 s timeout, fail-open → PASS
- [ ] Tuner loop built offline: false nudges, missed obligations → rule diffs
- [x] First rule table expected to be wrong; built for diffing it
- [x] Unit test for fail-open behavior
- [x] `make test` passes

### Module E3: Gap G-3 — Codex trust & merge semantics

> **DONE** (2026-09-18): `src/core/lint.ts` (re-export `lintRules` + `lintRulesText` = parseRules+lint, report `{ok, issues}`); subcomando `harriet lint [file]` (fallback ai default; exit 0/1). `lintRules` rigetta: id duplicati, action ignote, `when` always-true con azione bloccante, coppie tool non-commutative (stesso `when`, action diversa). La legge single-handler-per-event resta una proprietà di deployment (una sola voce per evento), il lint la rende verificabile.
- [x] Every hook change re-enters review (/hooks); structural mitigation: single-handler-per-event law (§6.1) registers exactly one handler per event — harriet itself
- [x] Rules-lint (harriet lint subcommand over rules.yaml) rejects any table whose per-event action set is non-commutative if a second handler existed
- [x] pi's documented chaining and opencode's sequential load order need no such law, but lint runs host-agnostically
- [x] Lint implementation in `src/core/lint.ts`
- [x] Unit test for lint rejecting non-commutative action sets
- [x] `make test` passes

### Module E4: Gap G-4 — Experimental API drift (opencode)

> **DONE** (2026-09-18): pin-test di regressione colocali in `src/adapters/opencode.test.ts` (convenzione del repo): `experimental.session.compacting` muta solo `context` (mai `prompt`), nessun push senza obligation; `chat.message` append-only (non muta i parts utente, blocchi solo in coda); `permission.ask` pinned inert. Il drift della API sperimentale si rompe nello strato adapter, non nel core.

**Definition of Done**:
- [x] Pin-tests in the core absorb breakage to the adapter layer only
- [x] `system.transform` / `session.compacting` prefixed experimental; behavior pinned with regression cases
- [x] No code change required beyond pin-test infrastructure
- [x] Regression test cases in `src/core/__tests__/`

### Module E5: Gap G-5 — Injection pollution & drift

> **DONE** (2026-09-18): tag unico per-iniezione: gli adapter (opencode/pi/codex) antepongono `[harness:<ruleId>]`; rimossi i tag hardcoded dai `text` delle regole (fonte unica). Cap per-sessione dei nudge in `runTurn` (`budgets.nudgeBytes`, default 500 in `DEFAULT_LIMITS`): contabilizza `bytes_injected` dal ledger di sessione; oltre cap l'nudge è droppato. Test su tag-prefix (1 solo tag) e cap.
- [x] Cap per session of nudges (configurable, default based on I-6: ≤ ~500 chars total)
- [x] Every injection prefixed-tagged: `[harness:<rule>]` so the model and the user can distinguish voice from harness
- [x] Unit test verifying tag prefix and per-session cap
- [x] `make test` passes

### Module E6: Gap G-6 — Latency tax

> **DONE** (2026-09-18): `src/core/facts-cache.ts` — cache `/tmp/harriet/<session>/facts.json`. La CLI (codex shim) a tool-time (pre_bash/pre_edit, PostToolUse) colleziona LIVE e poi `warmFactsCache` (fork-ahead); a prompt/stop legge la cache senza git (`collectCachedFacts`, miss→live+warm). Payload del tool presente → live (freschezza per i gate); assente → cached. "≲300ms" coperto dal pin no-git-at-prompt (test facts-cache: execSync lancia se invocato).
- [x] UserPromptSubmit handler must answer in ≲ 300 ms
- [x] Slow facts (git, ledger scan) forked ahead of time at PostToolUse, not at prompt time
- [x] Facts cached in session scratch file (`/tmp/harriet/<session_id>/facts.json`) for cross-event facts
- [x] Unit test for prompt-time performance
- [ ] `make test` passes

---

## Part F — Phased Rollout

### Module F1: P0 — Core + observe-only

> **DONE (2026-09-19)**: `observeOnly` nel core e nei tre adapter. Le candidate actions vengono calcolate e registrate nel ledger ma non diventano injection, block, rewrite o kickback. La CLI codex abilita il modo con `HARRIET_MODE=observe`; il ledger runtime è JSONL shardato per data e conserva `session` per l'isolamento.

**Definition of Done**:
- [x] `harriet-core` con triage facts e ledger; tutti e tre gli host wired con `observeOnly`
- [x] No injections, blocks, rewrites o continuations in observe-only
- [x] Ledger conserva la candidate action per misurare band distribution e false-positive cost
- [x] `make test` passes
- [x] `make typecheck` passes

### Module F2: P1 — Nudges on, gates off

**Definition of Done**:
- [ ] Activate `clarify-deictic`, `feature-report`, session-start context, compaction protection — all advisory injections
- [ ] Stop veto for spec-sync (UC-3) lands first on codex (native block) and pi (settled-kickback, §6.2); opencode gets the weaker debt form
- [ ] `make test` passes
- [ ] `make typecheck` passes

### Module F3: P2 — Gates + budget

**Definition of Done**:
- [ ] Pre-tool deny-list (UC-5), stagnation breaker (UC-4), Stage-2 ambiguous-band classifier
- [ ] Per-rule outcome scoring from the ledger starts feeding rule-table diffs
- [ ] `make test` passes
- [ ] `make typecheck` passes

### Module F4: P3 — Convergence with this repo

**Definition of Done**:
- [ ] The harriet becomes a client of the harness engine itself: GoalSpec/progress semantics for multi-turn missions
- [ ] Same trace/replay machinery for post-hoc session analysis
- [ ] `make test` passes
- [ ] `make typecheck` passes

---

## Part G — Testing & Quality

### Module G1: Test Infrastructure

**Definition of Done**:
- [ ] vitest configuration supports all core modules
- [ ] Mock adapters for codex/opencode/pi in test environment
- [ ] Ledger JSONL fixture files for test data
- [ ] All core modules have ≥ 10 unit test cases each
- [ ] `make test` runs full suite with 100% pass
- [ ] `make typecheck` passes (tsc --noEmit, zero errors)

### Module G2: CI Integration

**Definition of Done**:
- [ ] `make test` and `make typecheck` are CI-blocking
- [ ] New rule additions to rules.yaml are validated by lint
- [ ] Adapter wiring changes require corresponding test updates
- [ ] PR template references this plan (link to relevant modules)

### Module G3: Definition of Done Checklist (final)

Before claiming any module complete, ALL of the following must be verified:
- [ ] Code passes `make typecheck` (tsc --noEmit)
- [ ] Code passes `make test` (vitest) for the module
- [ ] Definition of Done sub-tasks for that module are checked off
- [ ] No new runtime dependencies introduced (zero-LLM invariants I-2)
- [ ] Host-agnostic core has no `if (host === "codex")` patterns (seam breach)
- [ ] Adapter tests exercise the specific host's event model
- [ ] Ledger format consistency verified across all adapters

---

## Appendix A — Adapter Quarantine Law (refines B1/B2)

B2's strength matrix (in the body) is authoritative and mirrored by `src/core/policy.ts::ENFORCEMENT`. This appendix records the *boundary rules* that keep that mapping from leaking into the core (I-1, §4.4/§5):

- **Translate, never decide.** An adapter may map names, shapes, and limits (hook events ↔ core verbs; JSON stdin/stdout; `timeout`; `additionalContextLimit`). It may never branch on policy.
- **No host branching in core.** `grep -rnE 'host\s*===?\s*"' src/core/` returns nothing (verified 2026-09-17). The only host name the core knows is the `HostId` key inside the data-only `ENFORCEMENT` matrix, consumed by the adapter — not an `if (host === …)`.
- **Enforcement honesty per primitive.** Each host declares, for every action, the real strength it can honour (`block` · `anchor-nudge` · `pass`); the core never assumes the strongest host. This is what lets P0 telemetry separate "rule misfired" from "host couldn't enforce".
- **Reconstructed stop-gate stays reconstructed.** opencode has no native stop event: the debt-on-next-turn form is a documented divergence (§5), not a hidden bug. It must never be silently upgraded to codex's `Stop`-block semantics.
- **Dead-hook discipline.** opencode `permission.ask` is declared-but-dead on 1.18.29 (§2 evidence); the adapter keeps it behind `HOOK_PERMISSION_ASK_LIVE=false` so it activates for free if upstream wires #7006/PR #19453 — no core change.
- **Single-handler-per-event (codex).** Concurrent same-event handlers can't cancel each other, so exactly one handler per event runs `harriet`; intra-event rule conflicts resolve deterministically in the core by priority (`evaluate` gate/stop categories) and `lintRules` rejects non-commutative tables (G-3, implemented in A2).
- **Experimental drift quarantine (opencode).** `experimental.chat.system.transform` and `experimental.session.compacting` are pinned by regression tests so breakage lands in the adapter layer only (G-4).
