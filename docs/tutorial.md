# Tutorial — Build your first agent

In 10 minuti costruisci un agente LLM che cerca e prenota voli, orchestrato da **harness**.

## Prerequisiti

- Node.js ≥ 18
- Progetto con `"type": "module"` e `harness` installato
- `tsx` per eseguire TypeScript senza build (`npx tsx <file>`)

---

## Step 1 — Definisci i tool

Ogni tool che l'agente può chiamare va dichiarato con i suoi **metadati** e il suo **esecutore**.

```ts
import { ToolMetadata } from "harness";

const searchFlightsMeta: ToolMetadata = {
  name: "search_flights",
  inputSchema: {
    type: "object",
    required: ["from", "to"],
    properties: {
      from: { type: "string" },
      to:   { type: "string" },
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["flights"],
    properties: { flights: { type: "array" } },
    additionalProperties: false,
  },
  produces: ["search_flights.flights"],
  enables: [],
  idempotent: true,
  retryPolicy: { maxAttempts: 2, backoffMs: 0 },
  policyTags: ["read"],
};

async function searchFlights(args: Record<string, unknown>) {
  // In produzione: chiamata API, query database, etc.
  return { flights: [{ number: "AZ123", price: 210 }] };
}
```

Il campo `produces` dice al harness quali fact key questo tool emette. Dopo l'esecuzione, il risultato `{ flights: [...] }` viene mappato su `state.facts["search_flights.flights"]`.

---

## Step 2 — Costruisci l'adattatore LLM

L'LLM riceve un contesto testuale (fatti noti, goal, recovery directives) e risponde con una `LlmProposal`.

```ts
import { LlmInterface, LlmProposal } from "harness";

function createLlm(script: LlmProposal[]): LlmInterface {
  const copy = [...script];
  return {
    plan: async (_context: string) => {
      const p = copy.shift();
      if (!p) return { type: "reply" };
      return p;
    },
  };
}
```

In produzione sostituisci `plan` con una vera chiamata API (OpenAI, Anthropic, Gemini, Ollama). Il contesto che l'LLM riceve contiene:

```
# policy
You propose actions only. The harness decides.

# state
{"destination":{"value":"JFK","source":"USER","confidence":"EXPLICIT",...}}

# recovery  (solo durante REPAIR/RECOVERY)
objective: spec-1
directives:
- Fix the failed tool call. Do not repeat the invalid argument.
```

---

## Step 3 — Collega tutto nell'Orchestrator

```ts
import { Orchestrator, EventLog, EMPTY_BUDGET } from "harness";

const llm = createLlm([
  // 1. proponi il goal
  {
    type: "goal_spec",
    spec: {
      predicates: [
        { id: "p1", weight: 1, op: "fact_verified", fact: "search_flights.flights" },
      ],
    },
  },
  // 2. chiama il tool
  { type: "tool_call", tool: "search_flights", args: { from: "FCO", to: "JFK" } },
]);

const orchestrator = new Orchestrator({
  llm,
  log: new EventLog(),
  tools: new Map([["search_flights", searchFlights]]),
  toolMetadata: new Map([["search_flights", searchFlightsMeta]]),
  budgets: { ...EMPTY_BUDGET },
});
```

---

## Step 4 — Esegui

```ts
const outcome = await orchestrator.runTurn({ destination: "JFK" });

if (outcome.status === "DONE") {
  console.log("Voli trovati:", outcome.state.facts["search_flights.flights"]?.value);
  console.log("Goal soddisfatti:", outcome.state.satisfiedGoals);
} else if (outcome.status === "ESCALATED") {
  console.log("Escalation:", outcome.intent);
} else {
  console.log("Abortito:", outcome.reason);
}
```

Output atteso:

```
Voli trovati: [{ number: "AZ123", price: 210 }]
Goal soddisfatti: p1
```

---

## Resultati possibili

L'`outcome` restituito da `runTurn` è uno di tre tipi:

| Status | Significato | Azione consigliata |
|--------|-------------|--------------------|
| `DONE` | Tutti i predicati del goal sono soddisfatti | Usa `outcome.state.facts` per il risultato |
| `ESCALATED` | Budget esaurito, loop rilevato, o richiesta dell'agente | Intervieni manualmente o riavvia con nuovi budget |
| `ABORTED` | Errore irrecuperabile (es. goal spec invalido senza budget repair) | Controlla `outcome.reason`, correggi e riprova |

---

## Cosa succede dentro al loop

```
Turn 0: user input → state.facts["destination"] = { value: "JFK", confidence: "EXPLICIT" }

Turn 1: LLM → goal_spec
  harness: parse → compile → setGoal → missingGoals = ["p1"]
  continue

Turn 2: LLM → tool_call(search_flights, {from:"FCO",to:"JFK"})
  harness: validate args ✓ → execute → validate output ✓
  harness: applyToolResult → state.facts["search_flights.flights"] = {...}
  harness: satisfyGoals → p1.evaluate(state) → true → markGoalSatisfied("p1")
  harness: evaluateProgress → STRONG_PROGRESS
  harness: decide → missingGoals empty → DONE
```

---

## Gestione errori

### Argomenti invalidi

Se l'LLM propone `args` che non rispettano `inputSchema`, il harness **non esegue il tool**. Invece:

1. Emette un `handleValidationFailure` con i dettagli delle violazioni.
2. Se c'è budget `repairAttemptsRemaining`, invia feedback strutturato nel prompt successivo (REPAIR mode).
3. L'LLM riceve esattamente cosa ha sbagliato e può correggere.

```ts
// Secondo tentativo con args corretti → DONE
```

### Tool transiente

Se un tool lancia eccezione e ha `retryPolicy`, il harness ritenta nello stesso turno LLM (nessun costo extra):

```ts
retryPolicy: { maxAttempts: 3, backoffMs: 100 }
```

Dopo `maxAttempts` tentativi, il fallimento viene registrato come `TRANSIENT_ERROR` e il progress engine reagisce (REGRESSION → RECOVER).

### Tool sconosciuto

Un `tool_call` per un tool non registrato produce un fallimento `IMPOSSIBLE`. Se ripetuto con la stessa firma, il loop-breaker scala dopo `sameFailureLimit` occorrenze.

---

## Personalizza i budget

```ts
const orchestrator = new Orchestrator({
  // ...
  budgets: {
    ...EMPTY_BUDGET,
    modelTurnsRemaining: 10,       // max 10 proposte LLM
    toolCallsRemaining: 20,        // max 20 chiamate tool
    repairAttemptsRemaining: 2,    // max 2 correzioni su args invalidi
    recoveryAttemptsRemaining: 1,  // max 1 cambio strategia
    sameFailureLimit: 5,           // tollera 5 failure identici prima di escalare
  },
});
```

---

## Debug & Audit

### Event Log

```ts
const log = new EventLog();
const orchestrator = new Orchestrator({ ..., log });

const outcome = await orchestrator.runTurn({ destination: "JFK" });
console.log(log.all()); // array di tutti gli eventi di transizione stato
```

### Trace + Replay

```ts
import { summarizeTraces, replay } from "harness";

// Dopo una run:
const summary = summarizeTraces(traces);
console.log(summary); // { modelTurns, toolCalls, escalations, recoveries, repairSuccess }

// Riproduci senza LLM:
await replay(traces, (event) => {
  console.log(event.phase, event.timestamp);
});
```

---

## Prossimi passi

1. Sostituisci l'LLM scriptato con una vera API (OpenAI, Anthropic, Ollama).
2. Aggiungi più tool: `book_flight`, `cancel_flight`, `lookup_weather`.
3. Crea `GoalSpec` con più predicati e pesi differenziati.
4. Collega `MemoryStore` per retention scoring su turni multipli.

Il file `use-cases/flight-booking.ts` contiene 4 scenari completi eseguibili con `make demo`.
