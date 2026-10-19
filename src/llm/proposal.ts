import type { GoalSpec } from "../dsl/goal-spec.js";

/** Provider-reported usage is optional because not every LLM transport exposes it. */
export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmProposal {
  type: "tool_call" | "goal_spec" | "reply";
  tool?: string;
  args?: Record<string, unknown>;
  spec?: GoalSpec;
  /** Optional provider usage; omitted when the transport does not report it. */
  usage?: LlmUsage;
}
