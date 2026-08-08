# Harness — Project Specification

Data: 2026-08-01
Stato: draft (da revisionare)
Versioni base: `llm_harness_architecture_design.docx` v1.0 · `docs/architecture.md` · `docs/superpowers/specs/2026-08-01-goal-predicates-dsl-design.md` (approvata)

Questa spec consolida l'architettura di sistema e il design della parte critica (Goal DSL + compilatore) in un unico documento coerente e implementabile per l'intero progetto harness.

---

## 1. Obiettivo

Costruire un runtime deterministico ("harness") per agenti LLM di produzione. L'harness — non il prompt — possiede stato, validazione, budget, recovery, escalation e contesto. L'LLM propone; l'harness decide.

> *The model may propose. The harness decides. State and policy are authoritative outside the model context.*

### 1.1 Non-obiettivi (scope escluso)

- Generazione di linguaggio (responsabilità LLM).
- UI/UX finale (solo il contratto `UserRequestIntent` e gli adapter).
- Modelli LLM / routing (solo l'interfaccia `llm.plan(context)`).
- Cosa l'LLM deve pensare (il prompt di sistema è un output del Context Compiler, non un requisito).

### 1.2 Success criteria di sistema

- Un task viene completato senza turni LLM per errori transienti (retry deterministici).
- Nessun retry/recupero illimitato: ogni recovery è limitata da budget e circuit breaker.
- Il successo semantico è misurato (progress engine), non assunto da un HTTP 200.
- Sessioni lunghe con contesto modello limitato (Context Compiler + pruning).
- L'utente può sbloccare un task con una richiesta minima strutturata (escalation).
- Ogni esecuzione è riproducibile via replay (trace persistiti, nessuna chiamata LLM).

---

## 2. Architettura

### 2.1 Flusso runtime

```
USER → Conversation Layer → HARNESS (State Manager, Policy/Guardrails, Tool Validator,
      Progress Engine, Recovery Controller, Escalation Policy, Context Compiler,
      Memory Manager, Budget Manager, Observability) → LLM
                                                           ↓
                                          proposed action → Harness
```

### 2.2 Separazione responsabilità

| Layer | Possiede | Non deve fare |
|-------|----------|---------------|
| LLM | Linguaggio, pianificazione, scelta tra azioni ammesse | Possedere policy, dichiarare successo, cambiare budget, ridefinire stato |
| Harness | Validazione, tool execution, stato, retry/fallback/escalation | Delegare decisioni di sicurezza/budget al modello |
| State manager | Stato canonico del task + eventi immutabili | Trattare il transcript come stato canonico |
| Progress engine | Utility/progress deterministici + segnali di loop | Chiedere a un LLM ogni decisione di progresso |
| Recovery controller | REPAIR/RECOVERY/escalation/abort secondo policy | Riprovare all'infinito |
| Context compiler | Contesto modello minimale per il prossimo turno | Scaricare tutta la telemetria nel prompt |
| UI adapter | Renderizzare UserRequestIntent | Inventare nuovo significato di business |

### 2.3 Invarianti architetturali

1. L'autorità sullo stato vive fuori dall'LLM.
2. Una risposta HTTP/tool riuscita non implica progresso semantico.
3. Il solo conteggio retry non basta: contano le firme di errore ripetute e i delta di progresso.
4. Il modello può proporre un'azione ma non autorizzarla.
5. Il recovery context è una proiezione dello stato, non un dump di telemetria.
6. L'escalation è una transizione di stato, non un fallback conversazionale illimitato.
7. Il pruning rimuove prima il contesto dal modello; stato autoritativo ed evidenza restano disponibili.

---

## 3. Stato canonico

```ts
type ExecutionState = {
  executionId: string
  goal: GoalState
  facts: Record<string, Fact>
  constraints: Constraint[]
  satisfiedGoals: string[]
  missingGoals: string[]
  lastAction?: ActionRecord
  failures: FailureRecord[]
  progress: ProgressState
  recovery: RecoveryState
  budgets: BudgetState
}

type Fact = {
  value: unknown
  source: "USER" | "TOOL" | "SYSTEM" | "DERIVED"
  confidence: "EXPLICIT" | "VERIFIED" | "DERIVED"
  schemaPath?: string        // percorso dello schema del tool da cui deriva il fact
  timestamp: string
  expiresAt?: string
}

type BudgetState = {
  modelTurnsRemaining: number
  toolCallsRemaining: number
  repairAttemptsRemaining: number
  recoveryAttemptsRemaining: number
  maxWallTimeMs: number
  estimatedCostRemaining: number
  sameFailureLimit: number
}
```

**Invariante:** il modello non controlla né decrementa i valori di budget. L'harness li decrementa e li fa rispettare. Fallimenti identici ripetuti short-circuit anche se il budget grezzo resta.

### 3.1 Transizioni di stato (eventi autoritativi)

| Evento | Mutazione | Fonte autoritativa |
|--------|-----------|--------------------|
| `USER_MESSAGE` | Fact/preferenze/risposte esplicite | Input utente + parser/validazione |
| `MODEL_ACTION_PROPOSED` | Nessuna mutazione di stato fidata | Solo proposta LLM |
| `GOAL_SPEC_PROPOSED` | GoalSpec pending, non verificata | Proposta LLM |
| `GOAL_SPEC_COMPILED` | GoalPredicate[] bindati e type-checked | Compiler harness |
| `ACTION_VALIDATED` | Intento azione accettato | Validator harness |
| `TOOL_SUCCEEDED` | Fact verificati + derivati | Risposta tool + validator |
| `TOOL_FAILED` | Failure record; nessun falso successo | Adapter tool/harness |
| `PROGRESS_EVALUATED` | Metriche di progresso + status | Progress engine deterministico |
| `RECOVERY_ENTERED` | livello++, budget-- | Recovery controller |
| `USER_ESCALATION` | UserRequestIntent pending | Escalation policy |
| `USER_RESPONSE` | Intent risolto + stato aggiornato | Input utente + validazione schema |

---

## 4. Goal DSL + Compilatore (parte critica)

### 4.1 Problema

Il progress engine richiede `GoalPredicate.evaluate(state)` deterministico, ma i predicati per task aperti non possono essere scritti a mano (non scala) né valutati dall'LLM (reintroduce valutazione probabilistica).

### 4.2 Soluzione

Separare proposta (LLM) da verifica (harness). All'avvio del task l'LLM emette una `GoalSpec` in **DSL vincolato**; l'harness la valida e la **compila** in funzioni pure `(state) => boolean`. Nessuna chiamata LLM durante l'esecuzione; il modello non può mai marcare i propri goal come soddisfatti.

### 4.3 Formato GoalSpec

```json
{
  "predicates": [
    {"id": "p1", "weight": 0.5, "op": "fact_equals", "fact": "destination", "value": "LAX"},
    {"id": "p2", "weight": 0.3, "op": "fact_verified", "fact": "flight.booked"},
    {"id": "p3", "weight": 0.2, "op": "entity_found", "entity": "hotel", "count": 1}
  ]
}
```

### 4.4 Operatori chiusi (set fisso, noto all'harness)

| op | Semantica | Argomenti |
|----|-----------|-----------|
| `fact_equals` | valore del fact == value (scalare) | fact, value |
| `fact_verified` | fact esiste con `source: "VERIFIED"` | fact |
| `fact_exists` | fact presente in stato canonico | fact |
| `entity_found` | entità canoniche del tipo >= count | entity, count |
| `constraint_satisfied` | vincolo esplicito soddisfatto | constraint |
| `goal_dependency` | predicato abilitato da un prerequisito | on |

**Niente operatori liberi.** `op` fuori dal set → rifiuto con feedback strutturato `{path, message, expected, actual}` che riusa il path REPAIR.

### 4.5 Contratto del compilatore

```
compile(spec: GoalSpec, toolMetadata, knownFacts) → GoalPredicate[] | CompileError[]
```

1. **Parse** — JSON valido, `id`/`op` noti.
2. **Bind** — ogni `fact` esiste in `knownFacts` o nello schema di output di un tool (`produces`); ogni `entity` è una categoria canonica nota.
3. **Type-check** — `fact_equals` solo su scalari; `entity_found` con `count: integer >= 1`.
4. **Output** — funzione pura `(state) => boolean` per predicato, cache per spec identica.

`weight ∈ (0, 1]`, somma non vincolata. Pesi proposti dall'LLM ma **non modificabili a runtime** dal modello.

```
goalUtility(state) = Σ weights(predicates satisfied) / Σ weights(predicates)
```

### 4.6 Information gain deterministico

Rilevanza determinata dalla referenza statica dei predicati (`schemaPath`), non da estrazione entità fuzzy:

```
fingerprint(fact) = hash(normalize(fact.rawValue, fact.schemaPath))
newFacts(t)     = verifiedFacts(t) − verifiedFacts(t−1)      // per fingerprint
relevantFacts   = fatti la cui schemaPath è referenziata da un predicato attivo
IG(t)           = |newFacts(t) ∩ relevantFacts| / max(1, |relevantFacts|)
```

Due risposte identiche dal tool → stessi fingerprint → `newFacts = ∅` → `IG = 0`, indipendentemente dalla dimensione della risposta.

---

## 5. Progress Engine

### 5.1 Modello di utility

```
P_t = a·ΔGoal + b·IG + c·Novelty + d·Expected + e·Constraint − f·Regression − g·Repetition − h·Error

ΔGoal = U_goal(S_t) − U_goal(S_(t−1))
```

| Segnale | Definizione | Implementazione deterministica |
|---------|-------------|-------------------------------|
| Goal progress | variazione dei goal predicati soddisfatti | delta di utility pesata |
| Information gain | nuovi fact verificati rilevanti | set difference per fingerprint + schemaPath |
| Action novelty | diversità dall'azione recente | firme canoniche delle azioni, similarità esatta/normalizzata |
| Expected progress | credito per prerequisiti che abilitano goal successivi | metadata tool: produces/enables |
| Constraint progress | movimento verso vincoli soddisfatti | delta predicato vincolo |
| Regression | perdita di stato verificato | delta utility negativo o fact verificati rimossi |
| Repetition | chiamate/firme di strategia ripetute | conteggio firme canoniche |
| Error penalty | nuovi errori che non contribuiscono al recovery | classificazione tipizzata + pesi di severità |

### 5.2 Stagnation

```
if IG(t) < ε for N consecutive turns and no expected-progress action pending
then status = STAGNATION
```

### 5.3 Loop detection (firme, non conteggi)

```
failureSignature  = hash({ type, tool, normalizedFieldErrors })
strategySignature = hash({ op, fact, value, entity })          // dagli operatori DSL

sameFailureSignatureCount  >= MAX_SAME_FAILURE   -> recoveryReason = LOOP
sameStrategySignatureCount >= MAX_SAME_STRATEGY  -> recoveryReason = STAGNATION
```

### 5.4 Status di progresso

| Status | Significato | Risposta controller |
|--------|-------------|---------------------|
| STRONG_PROGRESS | Delta utility grande o goal completato | Continua |
| PROGRESS | Delta positivo significativo | Continua |
| NEUTRAL | Pochi/nulla cambiamento, ma possibile prerequisito | Continua limitata |
| STAGNATION | Progresso basso/nullo ripetuto | Cambia strategia o RECOVERY |
| REGRESSION | Stato verificato o vincoli peggiorati | Recover, preserva i fact noti |
| LOOP | Firma azione/failure equivalente ripetuta | Rompi loop ed escalata |

---

## 6. Retry / Repair / Recovery State Machine

```
INIT → EXECUTING → VALIDATING
  ├── SUCCESS → DONE
  ├── TRANSIENT_ERROR → RETRY_TOOL → EXECUTING
  ├── INVALID_ARGUMENT → REPAIR → EXECUTING
  ├── POLICY_VIOLATION → REJECT / ASK USER
  ├── STAGNATION / LOOP → RECOVERY → EXECUTING
  └── IMPOSSIBLE / BUDGET → ESCALATE / ABORT
```

### 6.1 Tassonomia errori

| Tipo | Esempio | Azione raccomandata |
|------|---------|---------------------|
| Errore tool transiente | timeout, 503, rate limit | Retry con backoff limitato; **nessun turno LLM speso** |
| Argomenti malformati | tipo errato, enum invalido, campo obbligatorio mancante | REPAIR con feedback di validazione strutturato |
| Violazione policy | azione che richiede conferma o disallineata | Blocca; richiedi conferma o termina |
| Fallimento semantico | tool risponde valido ma inutile | Misura progresso; consenti cambio strategia |
| Fallimento semantico ripetuto | stesso risultato/strategia | RECOVERY; vieta di ripetere la strategia fallita |
| Informazione mancante | fact utente richiesto non disponibile | Escalation con richiesta minima |
| Richiesta impossibile | nessun tool/path policy-compliant | Escalation o abort con spiegazione |

### 6.2 Budget e circuit breaker

- L'harness decrementa e fa rispettare `BudgetState`; il modello non li controlla.
- Una recovery attempt è autorizzata solo se l'harness può mostrare un motivo per credere che un altro tentativo produca nuove informazioni o una strategia diversa.
- Fallimenti identici ripetuti short-circuit anche se il budget grezzo resta.

---

## 7. REPAIR / RECOVERY Context Injection

Interfaccia harness↔LLM: `RecoveryContext` — proiezione minimale e autoritativa dello stato + direttive di recovery controllate. **Nessun dump dello stato completo o delle metriche interne nel prompt.**

```ts
type RecoveryContext = {
  mode: "REPAIR" | "RECOVERY"
  objective: string
  currentState: { facts: Record<string, unknown>; satisfiedGoals: string[]; missingGoals: string[] }
  lastAction?: { tool: string; arguments: Record<string, unknown> }
  failure: { type: string; signature: string; reason: string }
  progress: { status: ProgressStatus; score: number; changedFacts: string[] }
  directives: RecoveryDirective[]
  constraints: { allowedActions: string[]; forbiddenActions: string[] }
  budget: { attemptsRemaining: number; toolCallsRemaining: number }
}
```

### 7.1 Fatto machine-readable vs guida naturale

- **Strutturato** per fact, vincoli, failure, budget.
- **Linguaggio naturale** per l'istruzione strategica: convertire lo score numerico in istruzione semantica ("i precedenti due tentativi non hanno prodotto progresso") invece di chiedere al modello di interpretare un numero grezzo.

### 7.2 REPAIR vs RECOVERY

| Mode | Scopo | Comportamento prompt |
|------|-------|----------------------|
| REPAIR | Correggere un difetto locale e ben identificato | Mostra azione fallita + errore di validazione + fact noti + target di riparazione esatto. Contesto piccolo. |
| RECOVERY | Cambiare strategia dopo stagnazione/regressione/ripetizione | Spiega perché la strategia precedente è bloccata, preserva i fact noti, fornisce strategie alternative ammesse e budget rimanente. |

### 7.3 REPAIR da GoalSpec non compilabile

Spec con `op` ignoto, `fact` non bindato o type mismatch → REPAIR con feedback strutturato:

```json
{
  "mode": "REPAIR",
  "failure": {"type": "INVALID_ARGUMENT", "tool": "goal_spec", "field": "p2.fact", "expected": "known_fact | tool.produces", "actual": "flight.booked"}
}
```

Il modello corregge la spec; **non può aggirarla**: senza `GOAL_SPEC_COMPILED` non c'è progress engine.

### 7.4 Regola di autorità unidirezionale

Il modello può consumare il recovery context e proporre una nuova azione. Non può modificare score di progresso, budget, stato di policy o fact canonici direttamente.

---

## 8. Level 3 User Escalation

Quando il budget di recovery è esaurito, l'escalation è una transizione di stato strutturata. L'harness determina quale informazione/decisione serve; la UI determina come renderizzarla; il modello può migliorare la formulazione senza cambiare la richiesta semantica.

```
Recovery Directives → Escalation Policy → UserRequestIntent
                                          ├─ structured UI
                                          └─ LLM wording (opzionale)
                                          → USER
```

### 8.1 Contratto UserRequestIntent

```ts
type UserRequestIntent = {
  type: "QUESTION" | "FORM" | "CONFIRMATION"
  reason: "MISSING_INFORMATION" | "CONSTRAINT_CONFLICT" | "AMBIGUITY" | "ACTION_CONFIRMATION"
  purpose: string
  requiredFields?: Field[]
  knownValues: Record<string, unknown>
  allowedAnswers?: unknown[]
  blocking: boolean
}

type Field = { id: string; type: "text" | "number" | "date" | "location" | "select"; required: boolean; options?: string[] }
```

### 8.2 Policy di rendering

| Tipo input | UI preferita | Ruolo LLM |
|------------|--------------|-----------|
| Valore strutturato | Form/control/select | Etichetta o breve spiegazione opzionale |
| Conferma sì/no | Pulsanti o prompt di conferma | Formulazione naturale opzionale |
| Spiegazione complessa | Chat message | Spiegazione naturale concisa |
| Preferenza ambigua | Chat o choice cards | Spiegare i trade-off |

**Regola chiave:** la generazione di wording è subordinata al contratto di intent. Se il modello aggiunge un requisito, cambia il campo richiesto o chiede dati inutili, la richiesta UI viene rifiutata e rigenerata dall'intent deterministico.

### 8.3 Ripresa dopo risposta utente

```
RECOVERY → USER_ESCALATION_PENDING → USER_RESPONSE → SCHEMA_VALIDATE → STATE_UPDATE → PROGRESS_ENGINE → EXECUTING
```

---

## 9. Memory, Context Management e Pruning

Le sessioni lunghe non si implementano appendendo transcript al contesto. Separare transcript, working state, long-term memory ed event history. Il contesto è compilato per ogni turno dalla proiezione più piccola utile.

```
SESSION → Transcript, Working State, Long-term Memory → Context Compiler → LLM
Tutti i raw event/tool result restano in Event Log.
```

### 9.1 Classi di memoria

| Classe | Ritenzione | Esempi |
|--------|-----------|--------|
| EPHEMERAL | Turno corrente o TTL breve | output parser intermedio, cursore paginazione tool |
| TASK_STATE | Finché il task completa | hotel selezionato, azione pending |
| USER_FACT | Persistente se stabile e appropriata | aeroporto di casa dichiarato |
| PREFERENCE | Persistente se espressa come stabile | preferisce hotel 4 stelle |
| DECISION | Session/task scoped | Kyoto rimosso dall'itinerario |
| CONSTRAINT | Finché cambiata esplicitamente o task finisce | cap di budget, intervallo date |
| TOOL_RESULT | Raw in event log; riassunto nel working state | risposta di ricerca e candidati selezionati |
| DERIVED | Ricalcolabile dove possibile | utility goal, score progresso, ranking |

### 9.2 Snapshot + event log

Event log append-only (autoritativo per audit); snapshot periodici (vista materializzata) per non ricostruire l'intera esecuzione.

```
Event 1..N → Snapshot @ N → Events N+1..M → Current State
```

### 9.3 Context Compiler

Priorità di compilazione:

```
Context = SystemPolicy + CurrentStateProjection + RelevantMemory + RecoveryContext? + RecentTurns + SelectedToolResults
```

1. policy e safety
2. goal/stato corrente
3. vincoli e decisioni utente espliciti
4. informazioni di recovery
5. conversazione recente rilevante
6. dettaglio storico opzionale

### 9.4 Retention score

```
Retention(m) = w_r·Recency + w_l·Relevance + w_i·Importance + w_c·ConstraintValue + w_u·UserExplicitness
```

| Score | Azione |
|-------|--------|
| > 0.80 | includi sempre |
| 0.50–0.80 | includi se il budget lo permette |
| 0.20–0.50 | recupera on demand |
| < 0.20 | ometti dal contesto corrente |

### 9.5 Operazioni di pruning

| Operazione | Significato | Dato autoritativo preservato? |
|------------|-------------|-------------------------------|
| EVICT | Rimuovi dal contesto modello corrente | Sì |
| SUMMARIZE | Rappresentazione derivata compatta per retrieval | Sì, se il raw event è conservato |
| FORGET | Elimina dalla memoria persistente (retention/privacy) | No; solo se esplicitamente permesso |

**No a summary ricorsivi** (catene summary-su-summary come fonte di verità). Preferire `raw events → stato canonico → context projection`. I summary sono proiezioni, non autorità.

---

## 10. Tool Contract

```ts
type ToolMetadata = {
  name: string
  inputSchema: JSONSchema
  outputSchema: JSONSchema
  produces: string[]        // fact/schemaPath che il tool può produrre
  enables: string[]         // goal/azioni che abilita
  idempotent: boolean
  retryPolicy?: { maxAttempts: number; backoffMs: number }
  policyTags: string[]
}
```

### 10.1 Successo tecnico vs semantico

L'adapter tool espone sia l'esito tecnico sia il payload semantico. Un HTTP 200 con risposta vuota/irrilevante è tecnicamente riuscito ma può avere progresso zero. Il progress engine valuta l'utilità semantica dopo la normalizzazione.

---

## 11. Orchestratore (pseudocodice di riferimento)

```ts
async function runTurn(input: UserInput) {
  state = stateManager.applyUserInput(state, input)

  while (budget.hasCapacity()) {
    const context = contextCompiler.build(state)
    const proposal = await llm.plan(context)

    const validation = harness.validateProposal(proposal, state)

    if (!validation.ok) {
      const decision = recoveryController.handleValidationFailure(state, validation)
      if (decision.type === "REPAIR") { state = decision.state; continue }
      if (decision.type === "ESCALATE") return escalate(decision.intent)
      return abort(decision.reason)
    }

    const result = await toolExecutor.execute(proposal.toolCall)
    state = stateManager.applyToolResult(state, result)

    const progress = progressEngine.evaluate(previousState, state)
    state = stateManager.recordProgress(state, progress)

    const decision = recoveryController.decide(state, progress)
    if (decision.type === "CONTINUE") continue
    if (decision.type === "RECOVER") { state = recoveryController.enterRecovery(state, decision); continue }
    if (decision.type === "ESCALATE") return escalate(decision.intent)
    if (decision.type === "DONE") return state.result
    return abort(decision.reason)
  }

  return escalate(escalationPolicy.fromBudgetExhaustion(state))
}
```

**Regola critica:** l'LLM non decrementa mai il proprio budget di retry, non dichiara un errore risolto, non marca un goal predicate come soddisfatto senza evidenza, non sovrascrive fact fidati. Sono operazioni del harness.

---

## 12. Sicurezza, Policy e Confini di Fiducia

1. Valida gli argomenti dei tool contro schema machine-readable prima dell'esecuzione.
2. Applica policy e authorization dopo la validazione dello schema e prima dell'esecuzione.
3. Richiedi conferma utente esplicita per azioni classificate come confirmation-required.
4. Tieni secret, credenziali e metadata di policy interni fuori dal contesto modello-visible se non strettamente necessario.
5. Registra source e stato di verifica dei fact che influenzano le decisioni.
6. Tratta i summary e i fact derivati dal modello come non fidati finché non validati o marcati come derived.

---

## 13. Osservabilità e Valutazione

Unità diagnostica principale: **execution trace** — cosa voleva l'utente, cosa credeva il harness, cosa ha proposto il modello, cosa è stato permesso, cosa ha restituito il tool, che progresso è stato misurato e perché è avvenuto recovery/escalation.

### 13.1 Metriche

| Metrica | Scopo |
|---------|-------|
| Turni modello per task | costo di ragionamento e loopiness |
| Tool call per task | efficienza di esecuzione |
| Distribuzione delta progresso | rileva stagnazione e piani tool deboli |
| Tasso successo repair | qualità di schema/feedback errori |
| Tasso successo recovery | se lo strategy switching funziona |
| Tasso escalation utente | quanto spesso l'esecuzione autonoma fallisce |
| Tasso risoluzione escalation | se le domande utente sbloccano i task |
| Tasso firme failure ripetute | rileva loop sistemici |
| Dimensione contesto + hit rate retrieval | efficienza memory/pruning |
| Costo e latenza per livello recovery | quantifica il valore dei controlli deterministici |

### 13.2 Trace schema

```json
{
  "executionId": "", "parentExecutionId": "", "timestamp": "",
  "phase": "", "stateVersion": 0,
  "model": {"name": "", "latencyMs": 0, "inputTokens": 0, "outputTokens": 0},
  "action": {"tool": "", "signature": ""},
  "validation": {"status": "", "violations": []},
  "tool": {"status": "", "latencyMs": 0},
  "progress": {"score": 0, "status": "", "components": {}},
  "recovery": {"level": 0, "reason": "", "budgetRemaining": {}},
  "escalation": {"type": "", "intentId": ""},
  "result": {"status": ""}
}
```

---

## 14. Roadmap di implementazione

| Fase | Scope | Exit criteria |
|------|-------|---------------|
| 1. Execution kernel | State model, event log, tool adapter, schema validation, budget | Esecuzione tool deterministica con trace auditable |
| **1.5 Goal DSL + compiler** | GoalSpec, set operatori, compile, errori strutturati, unit test | Spec validata/compilata con errori strutturati; funzioni pure testabili |
| 2. Progress engine | Goal predicates, utility, IG deterministico, firme, regression | Status di progresso riproducibile dallo stato registrato |
| 3. Recovery controller | REPAIR/RECOVERY state machine, budget, loop breaker | Nessun retry illimitato; recovery decisioni deterministiche |
| 4. Context compiler | State projection, relevant memory, token budgeting | Sessioni lunghe con contesto modello limitato |
| 5. Escalation API | UserRequestIntent + UI adapter + resume flow | L'utente sblocca un task senza riavviarlo |
| 6. Memory layer | Memory classes, retention, snapshotting, retrieval | Memoria persistente sopravvive alle sessioni senza replay transcript |
| 7. Evaluation | Synthetic failure suite, metriche cost/latency, replay | Test di regressione coprono tool failure, loop e pruning |

**L'ordine conta:** stato ed eventi → **Goal DSL + compiler (1.5)** → validazione/budget deterministici → progress engine → recovery → context compilation/memory → escalation/routing avanzato. La fase 1.5 precede il progress engine perché utility, IG, loop detection e context compiler dipendono tutti dai predicati compilati.

---

## 15. Struttura repository

```
/harness
  /state        state-manager.ts, goal-predicates.ts, event-log.ts
  /tools        tool-registry.ts, validator.ts, executor.ts, metadata.ts
  /progress     utility.ts, progress-engine.ts, signatures.ts, stagnation.ts
  /recovery     controller.ts, budgets.ts, directives.ts
  /escalation   policy.ts, intent.ts, ui-adapters.ts
  /memory       working-state.ts, long-term.ts, retention.ts, snapshots.ts
  /context      compiler.ts, projections.ts, token-budget.ts
  /policy       authorization.ts, guardrails.ts
  /observability trace.ts, metrics.ts, replay.ts
  /dsl          grammar.ts, parser.ts, compiler.ts, operators.ts   // fase 1.5
```

---

## 16. Strategia di test

### 16.1 Unit test deterministici

- Valutazione goal predicate e utility pesata.
- Progress score per stati di successo, neutro, regressivo e loop.
- Firme canoniche di azione e failure.
- Budget enforcement e circuit breaker.
- Generazione recovery directive.
- Generazione UserRequestIntent da informazione mancante e conflitto vincoli.
- Memory retention e decisioni di context pruning.
- **Compiler**: spec valida → funzione pura; op ignoto → errore con path/message; fact non legato → errore di bind; type mismatch → errore.
- **IG**: tool ripetuto → IG=0; nuovi fingerprint → IG>0; fatti non rilevanti → IG=0.

### 16.2 Replay test

Persistere trace completi e riprodurli senza chiamare l'LLM. Un cambio di recovery policy deve essere testabile contro trace storiche per vedere se livello recovery, tasso escalation o costo sono cambiati inattesi.

### 16.3 Test adversarial

- Il modello ripete gli stessi argomenti tool invalidi all'infinito.
- Il modello dichiara successo tool senza chiamata tool.
- Il tool ritorna HTTP success con risultati semanticamente vuoti.
- Il modello tenta un'azione proibita da policy con schema valido.
- Il pruning rimuove un vincolo utente critico.
- L'utente cambia un vincolo dopo l'escalation di recovery.
- Il modello di wording inventa un nuovo campo o cambia la domanda.
- **LLM che propone op fuori DSL** → REPAIR con feedback strutturato.
- **LLM che dichiara un predicato soddisfatto senza evidenza** → ignorato (valutazione solo dal compiler).

---

## 17. Anti-pattern da evitare

| Do | Avoid |
|----|-------|
| Stato e predicati deterministici | Transcript come stato canonico |
| Misurare progresso semantico, non solo tool success | Trattare HTTP 200 come progresso |
| Livelli recovery tipizzati e limitati | Retry ciechi modello→modello→modello |
| Iniettare RecoveryContext minimale | Dump di stato interno e telemetria nel prompt |
| Escalation utente con intent deterministico | Lasciare al modello decidere quali info richiedere |
| Compilare il contesto per turno | Appending di tutti i turni per sempre |
| Event log + snapshot | Summary ricorsivi come unica memoria |
| Wording modello come presentazione | Lasciare che il wording ridefinisca la semantica |
| Predicati LLM verificati dal harness | Predicati LLM valutati dall'LLM |
| DSL chiude il cerchio per task aperti | Predicati hand-written per task (non scala) |
| Rilevanza = referenza statica nei predicati | "Informazione nuova" basata su estrazione entità fuzzy |

---

## 18. Analogia OS

L'architettura è un OS attorno a un processo probabilistico: LLM = planner/process, tool = capability esterne, state manager = process state, guardrails/authorization = security boundary, budget = resource limits, recovery = supervision, context compiler = working-set manager, event log = audit trail. L'autonomia del modello è limitata dai controlli del runtime.

---

## 19. Decisioni prese (ADR riassuntivi)

| # | Decisione | Motivazione |
|---|-----------|-------------|
| 1 | Harness come control plane di esecuzione | Stato/policy autoritativi fuori dal contesto modello |
| 2 | Stato canonico + event log; transcript come evidenza | Audabilità e riproducibilità |
| 3 | Progresso deterministico da goal predicates | Osservabilità senza evaluator modello |
| 4 | GoalSpec LLM → compiler harness | Predicati per task aperti senza reintrodurre valutazione probabilistica |
| 5 | DSL a operatori chiusi | Validabilità strutturata, REPAIR riutilizzabile, firme stabili |
| 6 | IG per fingerprint + schemaPath | Rilevanza statica, no estrazione entità fuzzy |
| 7 | Retry/recovery come state machine con budget + circuit breaker | Nessun retry illimitato |
| 8 | RecoveryContext proiezione minimale | Non sovraccaricare il contesto modello |
| 9 | UserRequestIntent deterministico | Escalation minima, ripristinabile |
| 10 | Event log + snapshot, niente summary ricorsivi | Memoria autoritativa senza catene di proiezione |
| 11 | Replay test senza LLM | Regressione del harness stesso |
