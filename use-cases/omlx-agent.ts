/**
 * use-case: omlx-agent (LLM reale, zero-dep)
 *
 * Agente orchestrato da harness con un LLM self-hosted via oMLX su localhost
 * (endpoint OpenAI-compatible /chat/completions). Nessuna dipendenza: solo
 * fetch nativo di Node 18+.
 *
 * Configurazione (default = la stessa usata da homo):
 *   OMLX_BASE_URL=http://localhost:11434/v1
 *   OMLX_MODEL=mlx-community/Qwen2.5-32B-Instruct-4bit
 *   OMLX_API_KEY=<la tua key oMLX>
 *
 * Esegui:
 *   OMLX_API_KEY=... npx tsx use-cases/omlx-agent.ts
 *
 * Il modello propone goal_spec + tool_call in JSON; l'harness valida,
 * esegue il tool, valuta il progresso e decide.
 */

import {
  Orchestrator,
  EventLog,
  EMPTY_BUDGET,
  ToolMetadata,
  RunOutcome,
} from "../src/index.js";
import { createOmlxLlm } from "../src/llm/omlx.js";

// ── configurazione ────────────────────────────────────────────────
const OMLX_BASE_URL = process.env.OMLX_BASE_URL ?? "http://localhost:11434/v1";
const OMLX_MODEL = process.env.OMLX_MODEL ?? "mlx-community/Qwen2.5-32B-Instruct-4bit";
const OMLX_API_KEY = process.env.OMLX_API_KEY ?? "";

// ── tool: lookup_weather (deterministico, zero I/O reale) ─────────
const weatherMeta: ToolMetadata = {
  name: "lookup_weather",
  inputSchema: {
    type: "object",
    required: ["city"],
    properties: { city: { type: "string" } },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    required: ["current"],
    properties: { current: { type: "object" } },
    additionalProperties: false,
  },
  produces: ["lookup_weather.current"],
  enables: [],
  idempotent: true,
  policyTags: ["read"],
};

async function lookupWeather(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const city = String(args.city ?? "unknown");
  return {
    current: { city, tempC: 18, condition: "partly cloudy", humidity: 0.62 },
  };
}

// ── orchestratore ─────────────────────────────────────────────────
const orchestrator = new Orchestrator({
  llm: createOmlxLlm({ baseUrl: OMLX_BASE_URL, model: OMLX_MODEL, apiKey: OMLX_API_KEY, temperature: 0 }),
  log: new EventLog(),
  tools: new Map([["lookup_weather", lookupWeather]]),
  toolMetadata: new Map([["lookup_weather", weatherMeta]]),
  budgets: { ...EMPTY_BUDGET, modelTurnsRemaining: 8 },
});

const outcome: RunOutcome = await orchestrator.runTurn({ city: "Zurich" });

if (outcome.status === "DONE") {
  const current = outcome.state.facts["lookup_weather.current"]?.value;
  console.log("DONE — meteo:", JSON.stringify(current));
  console.log("goal soddisfatti:", outcome.state.satisfiedGoals.join(", "));
} else if (outcome.status === "ESCALATED") {
  console.log("ESCALATED — intent:", JSON.stringify(outcome.intent, null, 2));
} else {
  console.log("ABORTED —", outcome.reason);
}
