export type FactSource = "USER" | "TOOL" | "SYSTEM" | "DERIVED";
export type FactConfidence = "EXPLICIT" | "VERIFIED" | "DERIVED";

export interface Fact {
  value: unknown;
  source: FactSource;
  confidence: FactConfidence;
  schemaPath?: string;
  timestamp: string;
  expiresAt?: string;
}

export interface Constraint {
  id: string;
  description: string;
  satisfied: boolean;
  /** Auto-satisfied by the harness when `facts[fact].value` strictly matches `value` (or when the fact exists, if `value` is omitted). */
  fact?: string;
  value?: unknown;
}

export type ProgressStatus =
  | "STRONG_PROGRESS" | "PROGRESS" | "NEUTRAL"
  | "STAGNATION" | "REGRESSION" | "LOOP";

export interface ProgressState {
  status: ProgressStatus;
  score: number;
  components: Record<string, number>;
}

export interface RecoveryState {
  level: number;
  reason?: string;
  attemptsRemaining: number;
}

export interface BudgetState {
  modelTurnsRemaining: number;
  toolCallsRemaining: number;
  repairAttemptsRemaining: number;
  recoveryAttemptsRemaining: number;
  maxWallTimeMs: number;
  estimatedCostRemaining: number;
  sameFailureLimit: number;
}

export const EMPTY_BUDGET: BudgetState = {
  modelTurnsRemaining: 20,
  toolCallsRemaining: 50,
  repairAttemptsRemaining: 3,
  recoveryAttemptsRemaining: 2,
  maxWallTimeMs: 120_000,
  estimatedCostRemaining: 1000,
  sameFailureLimit: 3,
};

export type FailureType =
  | "TRANSIENT_ERROR" | "INVALID_ARGUMENT" | "POLICY_VIOLATION"
  | "SEMANTIC" | "MISSING_INFORMATION" | "IMPOSSIBLE";

export interface FailureRecord {
  id: string;
  type: FailureType;
  tool?: string;
  signature: string;
  reason: string;
  timestamp: string;
}

export interface ActionRecord {
  tool: string;
  arguments: Record<string, unknown>;
  signature: string;
  timestamp: string;
}

export interface GoalState {
  predicates: GoalPredicate[];
  utility: number;
  specId?: string;
}

export interface GoalPredicate {
  id: string;
  weight: number;
  evaluate: (state: ExecutionState) => boolean;
  signature: string;
  factRefs: string[];
}

export interface ExecutionState {
  executionId: string;
  goal: GoalState;
  facts: Record<string, Fact>;
  constraints: Constraint[];
  satisfiedGoals: string[];
  missingGoals: string[];
  lastAction?: ActionRecord;
  failures: FailureRecord[];
  progress: ProgressState;
  recovery: RecoveryState;
  budgets: BudgetState;
}

export function createInitialState(executionId: string, budgets: Partial<BudgetState> = {}): ExecutionState {
  return {
    executionId,
    goal: { predicates: [], utility: 0 },
    facts: {},
    constraints: [],
    satisfiedGoals: [],
    missingGoals: [],
    failures: [],
    progress: { status: "NEUTRAL", score: 0, components: {} },
    recovery: { level: 0, attemptsRemaining: budgets.recoveryAttemptsRemaining ?? 2 },
    budgets: { ...EMPTY_BUDGET, ...budgets },
  };
}
