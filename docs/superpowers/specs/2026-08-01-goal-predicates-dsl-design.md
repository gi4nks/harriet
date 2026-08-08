# Design: Goal Predicates DSL + Compiler

Data: 2026-08-01
Stato: approvato
Base: `llm_harness_architecture_design.docx` v1.0 (sezioni 2.1, 3) + critique del progress engine

---

## 1. Problema

Il progress engine dell'architettura originale poggia su `GoalPredicate.evaluate(state)` (una funzione booleana deterministica), ma il documento non spiega **da dove nascono questi predicati** per task aperti. Se li scrive l'LLM a runtime, si reintroduce la valutazione probabilistica che l'architettura vuole eliminare. Se li scrive a mano, non scala oltre pochi task noti.

## 2. Soluzione

Separare il momento in cui l'LLM **propone** gli obiettivi da quello in cui l'harness **verifica**:

- All'avvio del task l'LLM emette una `GoalSpec` strutturata in un **DSL vincolato**.
- L'harness la valida e la **compila** in funzioni pure `(state) => boolean`.
- La valutazione durante l'esecuzione è 100% deterministica: nessuna chiamata LLM, nessuna autorità del modello sulla soddisfazione dei goal.

> *The model proposes the goals. The harness compiles and verifies them.*

## 3. DSL vincolato

### 3.1 Formato

```json
{
  "predicates": [
    {"id": "p1", "weight": 0.5, "op": "fact_equals", "fact": "destination", "value": "LAX"},
    {"id": "p2", "weight": 0.3, "op": "fact_verified", "fact": "flight.booked"},
    {"id": "p3", "weight": 0.2, "op": "entity_found", "entity": "hotel", "count": 1}
  ]
}
```

### 3.2 Operatori chiusi (set fisso, noto all'harness)

| op | Semantica | Argomenti |
|----|-----------|-----------|
| `fact_equals` | valore del fact == value (scalare) | fact, value |
| `fact_verified` | fact esiste con `source: "VERIFIED"` | fact |
| `fact_exists` | fact presente in stato canonico | fact |
| `entity_found` | numero di entità canoniche del tipo >= count | entity, count |
| `constraint_satisfied` | vincolo esplicito soddisfatto | constraint |
| `goal_dependency` | predicato abilitato da un altro predicato (prerequisito) | on |

**Niente operatori liberi.** Qualsiasi `op` fuori dal set viene rifiutato dal compilatore con feedback strutturato, che riusa il path REPAIR della recovery state machine.

### 3.3 Pesi

`weight ∈ (0, 1]`, somma non vincolata; `goalUtility` resta `Σ satisfied / Σ weights` come da spec. I pesi sono proposti dall'LLM ma **non modificabili a runtime** dal modello: la soddisfazione è determinata solo dall'evaluate.

## 4. Compilatore

`compile(spec: GoalSpec, toolMetadata, knownFacts) → GoalPredicate[] | CompileError[]`

1. **Parse**: verifica che il JSON sia valido e che `id`, `op` siano stringhe note.
2. **Bind**: ogni `fact` deve esistere in `knownFacts` (fatti già stabiliti dall'utente) o nello schema di output di almeno un tool (`produces`). Ogni `entity` deve essere una categoria canonica nota.
3. **Type-check**: `fact_equals` solo su valori scalari (string, number, date); `entity_found` con `count: integer >= 1`.
4. **Rifiuto**: errori collezionati in un array, ciascuno con `{path, message, expected, actual}` — consumabile dal REPAIR context per far correggere la spec all'LLM.
5. **Output**: funzione pura `(state: ExecutionState) => boolean` per predicato, con cache per spec identica (hash della spec + version di stato).

L'output del compilatore è **testabile in unit test**: dato uno stato costruito, il predicato restituisce true/false deterministico.

## 5. Information gain deterministico

Risolve la parte "sottodeterminata" della spec originale (3.1, 3.3). La rilevanza dei fatti è determinata dagli stessi predicati compilati, non da estrazione entità fuzzy.

```
fingerprint(fact) = hash(normalize(fact.rawValue, fact.schemaPath))
newFacts(t)     = verifiedFacts(t) − verifiedFacts(t−1)      // per fingerprint
relevantFacts   = fatti la cui schemaPath è referenziata da un predicato attivo
IG(t)           = |newFacts(t) ∩ relevantFacts| / max(1, |relevantFacts|)
```

- `schemaPath` è il percorso dello schema del tool da cui il fact deriva (es. `search_flights.flights[].flightNumber`).
- Due risultati identici dal tool → stessi fingerprint → `newFacts = ∅` → `IG = 0`, indipendentemente dalla dimensione della risposta. Questo soddisfa la regola di stagnation della spec.
- Nessun LLM coinvolto: rilevanza = referenza statica nel DSL.

## 6. Loop/stagnation (invariati, ma ancorati ai predicati compilati)

- `sameFailureSignatureCount` su firme di errore: invariato.
- `sameStrategySignatureCount`: ora calcolato su **firme canoniche degli operatori** proposti, non su testo LLM. Due proposte con stessi `op`+`fact`+`value` collassano nella stessa firma.

## 7. Roadmap aggiornata

I predicati DSL + compilatore diventano una fase intermedia tra kernel ed engine:

| Fase | Scope |
|------|-------|
| 1. Execution kernel | stato, event log, tool adapter, validazione schema, budget |
| **1.5 Goal DSL + compilatore** | GoalSpec, set operatori, compiler, unit test |
| 2. Progress engine | utility, IG deterministico, firme, regression |
| 3. Recovery controller | REPAIR/RECOVERY, budget, loop breaker |
| ... | (invariato) |

Motivo: il progress engine, recovery e context compiler dipendono tutti dai predicati compilati. La fase 1.5 ha exit criteria propri e testabili indipendentemente.

## 8. Cosa cambia nel documento `docs/architecture.md`

- **Sezione 2.1** (Goal predicates): sostituire la definizione attuale con il flusso `GoalSpec (LLM, avvio task) → compile() → GoalPredicate[] (funzioni pure)`. Aggiungere il contratto `GoalSpec` e la tabella operatori.
- **Sezione 3.1/3.3** (utility e stagnation): aggiungere `fingerprint`, `newFacts`, `relevantFacts` e la formula IG concreta; rimuovere la dipendenza da "informazione nuova" indefinita.
- **Sezione 5** (REPAIR/RECOVERY): aggiungere il caso d'uso "GoalSpec non compila" come fonte di errore REPAIR con feedback strutturato.
- **Sezione 12** (roadmap): inserire la fase 1.5.

## 9. Test

- **Unit test compilatore**: spec valida → funzione pura; op ignoto → errore con path/message; fact non legato → errore di bind; type mismatch → errore.
- **Unit test IG**: tool ripetuto → IG=0; nuovi fingerprint → IG>0; fatti non rilevanti → IG=0.
- **Unit test goalUtility**: pesi, satisfatti parziali, saturazione.
- **Replay/adversarial**: LLM che propone op fuori DSL → REPAIR con feedback strutturato; LLM che dichiara predicato soddisfatto senza evidenza → ignorato (valutazione solo dal compilatore).

## 10. Anti-pattern evitati

- ✗ Predicati LLM valutati dall'LLM (valutazione probabilistica) — separazione proposta/verifica.
- ✗ Predicati hand-written per task (non scala) — DSL chiude il cerchio per task aperti.
- ✗ "Informazione nuova" basata su estrazione entità fuzzy — rilevanza = referenza statica nei predicati.
- ✗ LLM che marca i propri goal come soddisfatti — solo l'evaluate del compilatore conta.
