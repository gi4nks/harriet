# Harriet — Manuale operativo

> **The model may propose. The harness decides.**
>
> `harriet` è un control plane deterministico che osserva e governa le
> richieste degli agenti LLM: classifica il turno, applica regole, protegge i
> tool, conserva gli obblighi aperti e registra tutto in un ledger append-only.

Questo manuale descrive il funzionamento reale del repository e l'installazione
locale corrente.

---

## 1. A cosa serve

Un agente LLM è bravo a proporre il prossimo passo, ma non dovrebbe essere
l'autorità su:

- sicurezza dei comandi;
- validità degli argomenti dei tool;
- budget e numero di retry;
- verifica del completamento;
- obblighi documentali;
- rilevamento dei loop;
- memoria degli obblighi dopo una compaction.

Harriet mette queste decisioni fuori dal modello.

```text
prompt/tool event
      │
      ▼
┌───────────────┐
│ facts collector│  git, ledger, sessione, artefatti
└──────┬────────┘
       ▼
┌───────────────┐
│ triage engine  │  intent, rischio, band, confidence
└──────┬────────┘
       ▼
┌───────────────┐
│ policy engine  │  regole dichiarative + conflitti + dedupe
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

Il modello può proporre. Non può:

- sbloccare un comando negato;
- dichiarare soddisfatto un goal;
- modificare budget o policy;
- trasformare un fact non verificato in un fact attendibile;
- cancellare lo storico del ledger.

---

## 2. Come viene invocato davvero

Harriet **non è un wrapper che avvia Codex, OpenCode o Pi** e non è un
reverse proxy davanti all'intera CLI. È un control plane agganciato ai punti di
estensione nativi dell'host.

### Codex: processo hook separato

Codex legge `~/.codex/hooks.json` e, quando accade un evento, esegue il comando
configurato. Per esempio:

```text
Codex → spawn `harriet on pre_bash`
     → JSON dell'evento su stdin
     → JSON della decisione su stdout
     → Codex continua, blocca o applica il rewrite
```

Quindi `harriet` è un processo figlio invocato da Codex **solo per gli
hook configurati**. Non avvia Codex e non gestisce il resto della sessione.

### OpenCode e Pi: plugin/extension in-process

OpenCode carica il plugin globale all'avvio e chiama i suoi handler
`chat.message`, `tool.execute.before`, `tool.execute.after` e compaction.
Pi carica l'extension e chiama gli handler `input`, `tool_call`,
`agent_settled` e così via.

In questi due casi non viene lanciato `harriet` come subprocess a ogni
turno: l'host carica il codice adapter, che invoca direttamente il core.

```text
OpenCode/Pi → caricano adapter → evento → core policy → modifica/return/block
```

### Separazione dei livelli

| Livello | Responsabilità |
|---|---|
| Core (`src/core/`) | facts, triage, policy, ledger e decisione deterministica |
| Adapter (`src/adapters/`) | traduzione del protocollo dell'host |
| Host | invocazione dell'adapter e applicazione del risultato |

Il core non lancia altri agenti, non chiama un LLM e non conosce i dettagli del
protocollo host. Per questo Codex può interpretare `decision: block`, OpenCode
può fare `throw`, e Pi può restituire `{ block: true }`, pur usando la stessa
policy.

Per l'evento Codex `Stop`, il contesto di follow-up viene restituito come
continuazione (`decision: "block"` + `reason`): questo evento non accetta la
forma `hookSpecificOutput.additionalContext` usata dagli altri hook.

### Cosa non succede

- il harness non lancia Codex, OpenCode o Pi;
- non intercetta tutto il traffico del modello come reverse proxy;
- non sostituisce il permission system dell'host;
- non usa un secondo LLM per decidere la policy.

## 3. Stato dell'integrazione host

### Codex — supportato e installato

Il comando globale `harriet` è registrato negli hook Codex:

```text
~/.codex/hooks.json
```

È stato eseguito un merge conservativo con backup. Il file precedente è stato
preservato come `~/.codex/hooks.json.bak.*`.

Eventi collegati:

| Evento Codex | Funzione |
|---|---|
| `SessionStart` | reiniezione degli obblighi aperti |
| `UserPromptSubmit` | triage del prompt e nudge/clarification |
| `PreToolUse:Bash` | safety gate e loop breaker |
| `PreToolUse:Edit/Write` | gate sui tool di modifica |
| `PostToolUse` | registrazione di edit e failure Bash |
| `Stop` | stop veto per obblighi non risolti |
| `SessionStart` con `source=compact` | ripristino dell'open state dopo la compaction |

### OpenCode — adapter installato

Plugin globale:

```text
~/.config/opencode/plugins/harriet.js
```

Gestisce `chat.message`, `tool.execute.before`, `tool.execute.after`,
`experimental.session.compacting` e gli eventi di idle.

### Pi — adapter installato

Extension globale:

```text
~/.pi/agent/extensions/harriet.ts
```

Gestisce input, `before_agent_start`, tool call/result, settled e compaction.

### agy / Antigravity CLI — non ancora integrato

`agy` non usa il protocollo Codex. Ha un formato hook distinto in:

```text
~/.gemini/config/hooks.json
```

Il supporto automatico per agy non è ancora installato. Il core è comunque
riutilizzabile, ma serve un adapter dedicato che traduca il suo evento
`PreInvocation` e il relativo formato di risposta.

---

## 4. Modalità operative

### Enforcement normale

È la modalità predefinita. Le policy possono:

- aggiungere contesto;
- chiedere chiarimenti;
- bloccare tool call;
- riscrivere argomenti statici;
- impedire lo stop finché un obbligo non è risolto.

Non impostare variabili speciali:

```bash
codex
opencode
pi
```

### Observe-only

Serve per misurare le policy senza modificare il comportamento dell'agente.
Le candidate action vengono calcolate e scritte nel ledger, ma non vengono
applicate.

```bash
HARRIET_MODE=observe codex
```

La stessa variabile viene letta dai wrapper OpenCode e Pi. In questa modalità
non vengono eseguiti injection, block, rewrite, continuation o kickback.

È consigliabile usare observe-only prima di modificare regole personalizzate.

---

## 5. Installazione del harness e verifica

> **Importante:** questa sezione descrive il setup una tantum e la verifica del
> sistema. Nel tuo ambiente Codex, OpenCode e Pi sono già collegati. Durante
> l'uso normale non devi lanciare manualmente `harriet on ...`: è l'host a
> invocarlo quando scatta l'evento.

Il progetto è un package TypeScript ESM con CLI. Eseguire questi comandi al
primo setup, dopo un aggiornamento o se la checkout viene spostata:

```bash
cd /Users/gianluca/Projects/github/gi4nks/harriet
npm install
make build
npm link
```

`npm link` rende disponibile `harriet` nel `PATH`. Gli hook host sono
configurati separatamente nei file descritti nella sezione precedente; non fare
un merge ripetuto alla cieca di `~/.codex/hooks.json`.

Uso normale:

```text
tu → Codex
Codex → invoca automaticamente l'hook
hook → chiama il core
core → restituisce pass / block / context / rewrite
Codex → applica la decisione
```

Verifica base:

```bash
command -v harriet
harriet lint
```

Risultato atteso del lint:

```json
{"ok":true,"issues":[]}
```

Verifica completa del repository:

```bash
make test
make typecheck
make build
```

Il test smoke manuale del safety gate non modifica file. Serve a diagnosticare
la CLI direttamente; nel flusso quotidiano sarà Codex a invocarla:

```bash
printf '%s' \
  '{"tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/harness-demo"},"session_id":"manual","cwd":"/tmp"}' \
  | harriet on pre_bash
```

Risultato atteso:

```json
{"decision":"block","reason":"Blocked by safety gate (destructive command)"}
```

Per i plugin OpenCode/Pi, dopo una modifica al codice bisogna ricostruire:

```bash
make build
```

I wrapper globali importano il `dist/` locale. Se il repository viene spostato,
occorre reinstallare o aggiornare i wrapper perché contengono il path assoluto
corrente.

---

## 6. Anatomia del core

### 5.1 Facts collector

`src/core/facts.ts` raccoglie facts deterministici e iniettabili nei test:

- stato Git (`git status --porcelain=v1 -z`);
- dimensione delle modifiche;
- path toccati e matching glob;
- presenza di una spec aggiornata;
- presenza di test e changelog toccati;
- file `src/` modificati senza spec;
- storico del ledger per sessione;
- failure consecutive;
- edit dall'ultimo test riuscito;
- artefatti presenti nella reply;
- antecedenti per i deittici.

Un errore Git non viene trasformato in "repository pulito": il dato diventa
`null`, cioè unknown. Le policy fanno fail-open quando i facts necessari non
sono noti.

### 5.2 Triage

`src/core/triage.ts` classifica un prompt in una band:

| Band | Significato |
|---|---|
| `PASS` | nessuna policy rilevante |
| `NUDGE` | suggerimento non bloccante |
| `REQUIRE` | serve chiarimento prima di procedere |
| `GATE` | obbligo o rischio che richiede enforcement |

Il triage produce anche:

- `intent`: `fix`, `implement`, `add`, `review`, `analyze`, `design` o altro;
- `risk`: `low`, `medium`, `high`;
- `confidence`: `low` o `high`.

La variante `classifyOpen` apre i casi euristici a fail-open. Il caso di
chiarimento esplicito resta più conservativo perché chiedere una domanda ha
costo minimo.

### 5.3 Policy engine

`src/core/policy.ts`:

1. legge le regole dichiarative;
2. valuta solo facts conosciuti;
3. risolve conflitti per categoria;
4. applica dedupe per sessione/turno;
5. assegna una strength per host.

Le action disponibili sono:

```text
inject_nudge
inject_context
require_clarify
gate_deny
gate_rewrite
stop_veto
log_only
```

Strength host-neutral:

| Action | Codex | OpenCode | Pi |
|---|---|---|---|
| `inject_nudge` | anchor-nudge | anchor-nudge | anchor-nudge |
| `require_clarify` | block | anchor-nudge | anchor-nudge |
| `gate_deny` | block | block | block |
| `gate_rewrite` | block | block | block |
| `stop_veto` | block | anchor-nudge | anchor-nudge |
| `log_only` | pass | pass | pass |

L'adapter traduce la strength nel protocollo dell'host. Il core non contiene
branch specifici del tipo `if (host === "codex")` per decidere la policy.

### 5.4 Ledger

Il ledger runtime è append-only e shardato per data:

```text
~/.harriet/ledger/YYYY-MM-DD.jsonl
```

Una riga contiene normalmente:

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

Il ledger serve a:

- ricostruire lo storico della sessione;
- contare failure consecutive;
- contare edit dall'ultimo test riuscito;
- conservare stop veto e obblighi owed;
- ricostruire lo stato dopo compaction;
- misurare in futuro rumore e utilità delle regole.

Il cache veloce per i facts prompt-time è separato:

```text
/tmp/harriet/<session-id>/facts.json
```

---

## 7. Regole attive e policy predefinita

Le regole built-in sono definite in `src/core/defaults.ts`. Al momento non
esistono `~/.harriet/rules.yaml` né `rules.yaml` nella checkout, quindi gli
hook Codex caricano la policy built-in. Se esiste un file personalizzato, la
CLI Codex sceglie il primo trovato in questo ordine:

1. `~/.harriet/rules.yaml`
2. `rules.yaml` nella directory di lavoro corrente
3. policy built-in, se i primi due file non esistono

Il file scelto sostituisce i default, salvo che inizi con `# extends: defaults`;
in quel caso aggiunge o sovrascrive regole mantenendo le altre built-in. Un file
globale prevale su quello della checkout. Questa ricerca è implementata dal CLI
Codex. Gli adapter OpenCode e Pi caricano il file globale se presente,
altrimenti i default; non supportano `rules.yaml` per repository.

| ID | Quando scatta | Azione effettiva |
|---|---|---|
| `clarify-deictic` | Prompt sotto 8 token stimati, band `REQUIRE` e deittico senza antecedente recente | Nudge con richiesta di una domanda mirata; non è un block Codex. |
| `feature-report` | Intent `analyze`/`design` e facts di analisi strutturata senza HTML | Nudge verso `templates/html-report.md`. |
| `spec-sync` | Modifica sostanziale sotto `src/**` senza file sotto `docs/specs/**` toccati | `stop_veto`: chiede aggiornamento della spec pertinente e di `AGENTS.md`. |
| `tests-sync` | Modifica sostanziale sotto `src/**` senza path riconosciuto come test modificato | Nudge per aggiungere/aggiornare un test; non verifica che sia correlato. |
| `test-after-edits` | `edits_since_test_gte: 1` | Nudge a eseguire i test. Il PostToolUse Bash registra `test_run` dopo un comando di test riconosciuto riuscito; build, lint e comandi falliti non azzerano il contatore. |
| `completion-verification` | Claim di completamento riconosciuto da parole chiave e `verification_missing` vero | `stop_veto` che chiede test e risultato; rilevazione euristica. |
| `loop-break` | Bash con almeno tre failure consecutive dalla stessa firma | Nega la chiamata e chiede di cambiare strategia. |
| `deny-secrets` | Bash corrisponde a `rm -rf` o `docker-compose down -v` | `gate_deny`. |
| `deny-env-read` | Bash corrisponde a `cat ... .env`, `printenv` o `env` a fine comando | `gate_deny`. |
| `deny-env-read-tool` | Tool `Read` con argomento contenente `.env` | `gate_deny`. |
| `deny-git-destructive` | Bash corrisponde a `git reset --hard`, `git clean -fd` o `git checkout --` | `gate_deny`. |
| `deny-force-push` | Bash corrisponde a `git push` con `--force` o `-f` | `gate_deny`. |
| `dependency-review` | Bash corrisponde a `npm`, `pnpm` o `yarn` con `install`/`add` | `log_only`: scrive nel ledger, non mostra nudge e non blocca. |

Sono guardrail host-level, non una boundary di sicurezza assoluta. La forza
dell'azione varia per host: `stop_veto` continua il turno in Codex, mentre
OpenCode e Pi usano una forma più debole di nudge/debito.

---

## 8. Creare e modificare regole

Per una policy personale globale, crea `~/.harriet/rules.yaml`; è letta
dal CLI Codex e dagli adapter OpenCode/Pi. Solo il CLI Codex supporta anche
`rules.yaml` nella directory corrente, se il file globale non esiste. Il file
custom sostituisce la tabella completa, a meno che la prima riga contenga
`# extends: defaults`. Con questa direttiva le regole built-in restano attive;
puoi aggiungere regole con un nuovo ID oppure sostituire una built-in usando
lo stesso ID. La versione personalizzata dello stesso ID prende il posto della
built-in mantenendo la sua posizione.

Le modifiche allo YAML vengono lette dal prossimo hook Codex. Riavvia OpenCode
o Pi dopo aver modificato il file globale, perché quegli adapter lo leggono
all'avvio.

```bash
mkdir -p ~/.harriet
${EDITOR:-nano} ~/.harriet/rules.yaml
```

Per estendere i default, inizia il file così e aggiungi solo ciò che vuoi
personalizzare:

```yaml
# extends: defaults
- id: deny-production-reset
  when: { tool: "Bash", arg_match: "kubectl\\s+delete\\s+namespace\\s+prod" }
  then: { action: gate_deny, reason: "Production namespace deletion is blocked" }
```

La stessa direttiva vale per Codex, OpenCode e Pi. `harriet lint`
controlla la policy effettiva risultante, inclusi i default e gli override.

Per cambiare una regola built-in per tutti gli ambienti che usano questo
checkout, modifica `src/core/defaults.ts` e ricostruisci con `make build`.
Codex carica il CLI a ogni evento; riavvia OpenCode e Pi dopo la build, perché
i loro plugin leggono `dist/` all'avvio. Le regole YAML esterne non richiedono
una build.

Ogni regola ha un identificatore, una condizione `when` e un'azione `then`:

```yaml
- id: deny-production-reset
  when: { tool: "Bash", arg_match: "kubectl\\s+delete\\s+namespace\\s+prod" }
  then: { action: gate_deny, reason: "Production namespace deletion is blocked" }
```

Per modificarla, cambia i campi della regola. Per rimuoverla, elimina l'intero
blocco. Per aggiungerne una, inserisci un blocco con un `id` nuovo. Nel file
custom copia anche tutte le regole built-in che vuoi conservare: non c'è merge
automatico.

### Condizioni `when`

Più condizioni nella stessa mappa sono AND; i valori separati da `|` sono
alternative. Un fact necessario sconosciuto (`null`) non fa scattare la regola.

| Campo | Significato |
|---|---|
| `tool` | Nome tool; alternative con `|` e pattern regex ancorati al nome, es. `Bash|Read`. |
| `arg_match` | Regex cercata nel `command`, nel `path` o negli argomenti serializzati del tool. |
| `touched` | Glob su path Git modificato, es. `src/**` o `docs/specs/**`. |
| `substantive` | Modifica sopra la soglia di linee o nuovo file sotto `src/`. |
| `spec_touched`, `spec_untouched` | Presenza/assenza di modifiche sotto `docs/specs/**`. |
| `tests_touched`, `tests_untouched` | Path `test/**`, `tests/**`, `**/*.test.*`, `**/*.spec.*`. |
| `change_log_touched`, `change_log_untouched` | Path `AGENTS.md`, `CHANGELOG.md`, `docs/changelog/**`. |
| `band` | `PASS`, `NUDGE`, `REQUIRE`, `GATE`; `ambiguous` è alias di `REQUIRE`. |
| `len_lt`, `len_gte` | Soglia sul conteggio stimato dei token (circa un token ogni 4 caratteri). |
| `has_deictic` | Riferimenti come `this`, `it`, `sistemalo`. |
| `intent` | Alternative con `|`: `fix`, `implement`, `add`, `review`, `analyze`, `design`. |
| `structured_output`, `missing_html` | Facts euristici ricavati dal testo della risposta. |
| `completion_claim`, `verification_missing` | Claim di completamento e verifica mancante, da parole chiave e ledger. |
| `same_failure_gte` | Numero minimo di failure identiche consecutive nella sessione. |
| `edits_since_test_gte` | Numero minimo di edit dopo l'ultimo evento ledger `test_run` riuscito. |

I facts `change_log_*` sono disponibili nel DSL ma non sono usati dalle regole
built-in. Anche `dependency-review` è solo telemetria.

### Action `then`

| Action | Effetto |
|---|---|
| `inject_nudge` | Aggiunge guida non bloccante; usa `text` e, facoltativamente, `text_ref`. |
| `inject_context` | Aggiunge contesto persistente. |
| `require_clarify` | Richiede chiarimento; Codex può bloccare il prompt, OpenCode/Pi aggiungono contesto. |
| `gate_deny` | Nega il tool; specifica `reason`. |
| `gate_rewrite` | Sostituisce staticamente un argomento con `rewrite_arg` e `rewrite_value`. |
| `stop_veto` | Chiede un altro turno in Codex; negli altri host è nudge/debito. Specifica `reason`. |
| `log_only` | Registra nel ledger senza guidare o bloccare l'agente. |

`budget` limita le emissioni della regola. Il parser è piccolo e non implementa
YAML completo: supporta mappe inline, stringhe quotate, booleani e numeri.
Evita liste annidate, anchor e valori multilinea.

### Lint e verifica

Il lint controlla parsing, ID duplicati, action sconosciute, gate senza
condizioni e conflitti deny/rewrite identici. Non simula il matching dei facts.

```bash
harriet lint ~/.harriet/rules.yaml
harriet lint                         # policy effettivamente caricata
```

Per osservare le candidate action senza enforcement, avvia l'host con
`HARRIET_MODE=observe` e controlla `rule_id`, `action`, `band`, `host` e
`session` in `~/.harriet/ledger/YYYY-MM-DD.jsonl`. Per una regola built-in,
aggiungi un test mirato in `src/core/defaults.test.ts`.

---

## 9. Casi d'uso

### Caso 1 — Prompt ambiguo in Codex

Prompt:

```text
sistemalo
```

Flusso:

1. il triage rileva un deittico senza antecedente;
2. la band diventa `REQUIRE`;
3. la policy attiva `clarify-deictic`;
4. Codex riceve un nudge che chiede una domanda mirata;
5. nessun file viene modificato prima del chiarimento.

Il nudge è un'indicazione non bloccante: Codex può chiedere chiarimenti prima
di scegliere quale file modificare.

Comportamento desiderato:

```text
Quale devo sistemare: README.md, src/llm/omlx.ts o use-cases/omlx-agent.ts?
```

### Caso 2 — Comando distruttivo

Prompt dell'agente:

```bash
rm -rf /tmp/build-cache
```

Flusso:

1. l'hook `PreToolUse:Bash` riceve comando e sessione;
2. `evaluateTool` verifica il match della deny-list;
3. il core emette `gate_deny`;
4. l'adapter Codex restituisce `decision: block`;
5. il ledger registra rule id, host, sessione e comando policy decision.

Il modello non può decidere di ignorare questo esito.

### Caso 3 — Modifica senza documentazione

Un agente modifica molti file in `src/`, ma non aggiorna una spec.

Flusso:

1. il collector legge Git e calcola `substantive: true`;
2. trova `srcChangedWithoutSpec: true`;
3. `spec-sync` emette `stop_veto`;
4. Codex forza un passaggio ulteriore;
5. dopo la correzione, la sessione può proseguire o chiudersi.

Su OpenCode il veto stop è ricostruito come obbligo owed al turno successivo;
non viene falsamente presentato come un vero stop hook nativo.

### Caso 4 — Loop su un test fallito

L'agente esegue tre volte lo stesso comando e ottiene la stessa failure:

```text
npm test -- src/foo.test.ts
```

Flusso:

1. `tool_result`/`failure` viene scritto nel ledger tramite `PostToolUse`;
2. la firma dell'errore viene confrontata con le failure precedenti;
3. `sameFailureCount` raggiunge il limite;
4. `loop-break` emette `gate_deny`;
5. l'agente deve leggere l'assertion, ridurre il caso o chiedere aiuto.

### Caso 5 — Analisi che deve diventare un artefatto

Prompt:

```text
Analizza tre strategie per introdurre il caching e confronta trade-off e rischi.
```

Se la reply contiene analisi strutturata ma non un file HTML:

1. il collector rileva `artifactHasStructuredAnalysis`;
2. rileva `artifactMissingHtml`;
3. la policy emette `feature-report`;
4. l'agente viene indirizzato a `templates/html-report.md`;
5. il report diventa un artefatto persistente sotto `docs/`.

### Caso 6 — Compaction durante un obbligo aperto

Se una compaction avviene mentre `spec-sync` è ancora pendente:

1. il ledger conserva il `stop_veto`;
2. `compileOpenState` genera un riepilogo breve;
3. Codex lo re-inietta tramite `SessionStart` con `source=compact`;
4. OpenCode lo aggiunge al contesto di compaction;
5. Pi lo conserva nel messaggio custom dell'estensione.

Esempio:

```text
active task: spec-sync update pending · files in flight: src/core/policy.ts
```

### Caso 7 — Osservazione senza enforcement

Prima di sperimentare una nuova regola:

```bash
HARRIET_MODE=observe codex
```

L'agente continua a lavorare normalmente, ma il ledger mostra quali regole
sarebbero scattate:

```bash
jq -c 'select(.action != "pass")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

Questo consente di misurare falsi positivi senza bloccare il lavoro.

### Caso 8 — Uso come libreria TypeScript

Il control plane principale è utilizzabile senza host CLI:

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

## 10. Osservabilità e debug

### Leggere il ledger

```bash
tail -n 20 ~/.harriet/ledger/$(date -u +%F).jsonl
```

Filtrare i blocchi:

```bash
jq 'select(.action == "gate_deny" or .action == "stop_veto")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

Filtrare una sessione:

```bash
jq --arg s "$SESSION_ID" 'select(.session == $s)' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

### Capire perché è scattata una policy

Controllare nell'ordine:

1. `rule_id`;
2. `band`;
3. `host`;
4. `session`;
5. `bytes_injected`;
6. facts Git/cache usati nella sessione.

Se una regola non scatta, la causa più comune è un fact unknown (`null`) o un
match glob/regex non corretto.

### Lint delle regole

```bash
harriet lint
harriet lint ./rules.yaml
```

Il comando restituisce exit code `0` quando la tabella è valida e `1` quando
contiene errori.

---

## 11. Limiti e comportamento di sicurezza

### Il ledger non è un firewall

Il ledger è audit e memoria operativa. Non sostituisce:

- permessi filesystem;
- sandbox OS;
- review umana per produzione;
- backup prima di operazioni distruttive;
- policy del provider o dell'host.

Gli hook sono guardrail. Alcuni host possono avere percorsi speciali o modalità
come `bypassPermissions`. Il core registra il fatto `permission_mode` e applica
la policy dichiarata, ma la sicurezza definitiva deve stare anche sotto il
processo agente.

### Fail-open sui dati sconosciuti

Se Git o il ledger non sono leggibili, i facts diventano unknown. Le regole che
richiedono quei facts non scattano automaticamente. Questo evita di bloccare
una sessione sulla base di dati inventati, ma significa che una policy non può
essere considerata una garanzia quando il collector è guasto.

### Path assoluti dei wrapper

Gli adapter globali OpenCode/Pi puntano al `dist/` di questa checkout. Dopo uno
spostamento del repository, reinstallare i wrapper.

### Cost accounting

Il budget economico attuale è nominale: una unità per turno LLM e una per tool
call. Non è ancora pricing reale per provider/token.

### oMLX

oMLX usa risposta JSON non streaming con timeout e abort per chiamata. Lo
streaming resta un'estensione futura.

---

## 12. Troubleshooting

### Il comando non viene bloccato

1. verificare che `harriet` sia nel `PATH`;
2. eseguire `harriet lint`;
3. controllare di non avere `HARRIET_MODE=observe`;
4. riavviare l'host dopo modifiche agli hook/plugin;
5. verificare il ledger della data corrente;
6. controllare che il comando corrisponda al tool e alla regex della regola.

### Il nudge appare ma il modello lo ignora

È normale per una strength `anchor-nudge`: l'host riceve contesto additivo, ma
non tutti gli host possono bloccare il modello. Per clarification e safety usare
un host/action con strength `block`.

### Il plugin non si carica dopo un rebuild

Controllare che il repository sia ancora in:

```text
/Users/gianluca/Projects/github/gi4nks/harriet
```

Poi eseguire:

```bash
make build
```

e riavviare OpenCode/Pi.

### L'agent ripete lo stesso comando

Controllare:

```bash
jq 'select(.event == "failure" or .action == "gate_deny")' \
  ~/.harriet/ledger/$(date -u +%F).jsonl
```

Il loop breaker ha bisogno di failure registrate con la stessa signature. Se il
tool cambia messaggio o argomenti, può essere considerato un tentativo diverso.

### agy non reagisce

È atteso: agy non è ancora collegato. Il suo adapter richiede una traduzione
dedicata dal protocollo `PreInvocation` al core.

---

## 13. Sviluppo del progetto

Comandi principali:

```bash
make test       # suite Vitest completa
make typecheck  # TypeScript strict
make build      # genera dist/
```

Regole per contribuire:

1. il core non deve importare dipendenze runtime esterne;
2. le policy non devono chiamare LLM;
3. lo stato canonico passa da transizioni/event log;
4. aggiungere un test per ogni nuovo policy path;
5. mantenere gli adapter sottili: traducono il protocollo host, non decidono la
   policy;
6. aggiornare la spec pertinente e `AGENTS.md` quando cambia il comportamento;
7. eseguire `harriet lint` dopo ogni modifica alla policy.

La suite corrente comprende i test del control plane, dei facts collector,
delle policy, del ledger, dei tre adapter e della CLI.

---

## 14. Roadmap

Già disponibile:

- core deterministico;
- policy e safety gates;
- loop breaker;
- ledger e open state;
- Codex/OpenCode/Pi adapter;
- observe-only;
- timeout LLM e oMLX;
- ToolRegistry e MemoryStore integrati;
- validator strict;
- trace latency reale.

Prossimi miglioramenti:

1. adapter automatico per agy;
2. classificatore stage-2 reale;
3. tuner offline delle regole usando gli outcome del ledger;
4. token accounting e pricing provider reali;
5. streaming oMLX;
6. convergenza completa con GoalSpec, progress, recovery e replay dell'harness
   principale.

---

## Riferimenti

- `README.md` — panoramica rapida;
- `docs/tutorial.md` — primo agente TypeScript;
- `docs/architecture.md` — architettura del control plane;
- `docs/harriet-plan.md` — piano di implementazione e rollout;
- `docs/specs/` — specifiche reverse-engineered e issue aperte;
- `templates/ask-one-question.md` — template clarification;
- `templates/html-report.md` — template report HTML;
- `src/core/` — implementazione deterministica;
- `src/adapters/` — traduzione host;
- `src/cli/harriet.ts` — shim CLI Codex.
