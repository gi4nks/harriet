export type UserRequestType = "QUESTION" | "FORM" | "CONFIRMATION";
export type EscalationReason =
  | "MISSING_INFORMATION" | "CONSTRAINT_CONFLICT" | "AMBIGUITY" | "ACTION_CONFIRMATION"
  | "BUDGET_EXHAUSTED" | "LOOP" | "IMPOSSIBLE" | "NO_ACTION" | "POLICY_VIOLATION";

export interface Field {
  id: string;
  type: "text" | "number" | "date" | "location" | "select";
  required: boolean;
  options?: string[];
}

export interface UserRequestIntent {
  type: UserRequestType;
  reason: EscalationReason;
  purpose: string;
  requiredFields?: Field[];
  knownValues: Record<string, unknown>;
  allowedAnswers?: unknown[];
  blocking: boolean;
}
