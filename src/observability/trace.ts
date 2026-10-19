export interface TraceEvent {
  executionId: string;
  parentExecutionId?: string;
  timestamp: string;
  phase: string;
  stateVersion?: number;
  model?: { name: string; latencyMs: number; inputTokens?: number; outputTokens?: number };
  action?: { tool: string; signature: string };
  validation?: { status: string; violations: Array<{ path: string; message: string }> };
  tool?: { status: string; latencyMs: number };
  progress?: { score: number; status: string };
  recovery?: { level: number; reason: string };
  escalation?: { type: string; intentId: string };
  result?: { status: string };
}

export class TraceRecorder {
  private events: TraceEvent[] = [];

  record(e: TraceEvent): void {
    this.events.push(e);
  }

  getAll(): readonly TraceEvent[] {
    return this.events;
  }
}
