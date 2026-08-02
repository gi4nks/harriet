export type MemoryClass =
  | "EPHEMERAL" | "TASK_STATE" | "USER_FACT" | "PREFERENCE"
  | "DECISION" | "CONSTRAINT" | "TOOL_RESULT" | "DERIVED";

export interface MemoryEntry {
  id: string;
  cls: MemoryClass;
  content: string;
  createdAt: number;
  lastAccessedAt: number;
}

export class MemoryStore {
  private entries = new Map<string, MemoryEntry>();

  put(e: MemoryEntry): void {
    this.entries.set(e.id, { ...e });
  }

  get(id: string): MemoryEntry | undefined {
    return this.entries.get(id);
  }

  remove(id: string): void {
    this.entries.delete(id);
  }

  search(query: string): MemoryEntry[] {
    const q = query.toLowerCase();
    return [...this.entries.values()].filter((e) => e.content.toLowerCase().includes(q));
  }

  all(): MemoryEntry[] {
    return [...this.entries.values()];
  }
}

export interface RetentionWeights {
  recency: number; relevance: number; importance: number; constraint: number; explicit: number;
}

export const DEFAULT_RETENTION_WEIGHTS: RetentionWeights = {
  recency: 0.2, relevance: 0.3, importance: 0.2, constraint: 0.1, explicit: 0.2,
};

const EXPLICITNESS: Record<MemoryClass, number> = {
  EPHEMERAL: 0, TASK_STATE: 0.4, USER_FACT: 1, PREFERENCE: 0.9,
  DECISION: 0.7, CONSTRAINT: 1, TOOL_RESULT: 0.5, DERIVED: 0.2,
};

export function retentionScore(entry: MemoryEntry, weights: RetentionWeights, now: number): number {
  const age = now - entry.createdAt;
  const recency = 1 / (1 + age);
  const relevance = 1 / (1 + (now - entry.lastAccessedAt));
  const explicit = EXPLICITNESS[entry.cls];
  return (
    weights.recency * recency +
    weights.relevance * relevance +
    weights.importance * (entry.cls === "CONSTRAINT" ? 1 : 0.5) +
    weights.constraint * (entry.cls === "CONSTRAINT" ? 1 : 0) +
    weights.explicit * explicit
  );
}
