import type { TraceEvent } from "./trace.js";

export interface MetricsSummary {
  modelTurns: number;
  toolCalls: number;
  escalations: number;
  recoveries: number;
  repairSuccess: number;
}

export function summarizeTraces(traces: readonly TraceEvent[]): MetricsSummary {
  return {
    modelTurns: traces.filter((t) => t.phase === "LLM_PROPOSAL").length,
    toolCalls: traces.filter((t) => t.tool && t.tool.status === "ok").length,
    escalations: traces.filter((t) => t.escalation).length,
    recoveries: traces.filter((t) => t.recovery).length,
    repairSuccess: traces.filter((t) => t.validation?.status === "ok").length,
  };
}

export function replay(traces: readonly TraceEvent[], handler: (e: TraceEvent) => void): void {
  for (const e of traces) handler(e);
}
