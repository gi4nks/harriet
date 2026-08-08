export type HarnessEventType =
  | "USER_MESSAGE"
  | "MODEL_ACTION_PROPOSED"
  | "GOAL_SPEC_PROPOSED"
  | "GOAL_SPEC_COMPILED"
  | "CONSTRAINTS_SEEDED"
  | "CONSTRAINT_SATISFIED"
  | "ACTION_VALIDATED"
  | "TOOL_SUCCEEDED"
  | "TOOL_FAILED"
  | "PROGRESS_EVALUATED"
  | "RECOVERY_ENTERED"
  | "USER_ESCALATION"
  | "USER_RESPONSE";

export interface HarnessEvent {
  id: number;
  executionId: string;
  type: HarnessEventType;
  timestamp: string;
  payload?: unknown;
}

export class EventLog {
  private events: HarnessEvent[] = [];
  private nextId = 0;

  append(executionId: string, type: HarnessEventType, payload?: unknown): HarnessEvent {
    const event: HarnessEvent = {
      id: this.nextId++,
      executionId,
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.events.push(event);
    return event;
  }

  getAll(): readonly HarnessEvent[] {
    return this.events;
  }

  since(id: number): readonly HarnessEvent[] {
    return this.events.filter((e) => e.id >= id);
  }

  count(): number {
    return this.events.length;
  }
}
