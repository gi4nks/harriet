import type { LlmProposal } from "../orchestrator.js";
import type { GoalSpec } from "../dsl/goal-spec.js";

/**
 * Parses a raw LLM text response into a structured LlmProposal.
 * Tolerates fenced JSON (```json ... ```) and trailing prose; any
 * unparseable output degrades to a safe `{ type: "reply" }` so the
 * harness no-op detection can handle it deterministically.
 */
export function parseProposal(text: string): LlmProposal {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (parsed.type === "goal_spec" && parsed.spec && typeof parsed.spec === "object") {
      return { type: "goal_spec", spec: parsed.spec as unknown as GoalSpec };
    }
    if (parsed.type === "tool_call" && typeof parsed.tool === "string") {
      return {
        type: "tool_call",
        tool: parsed.tool,
        args: (parsed.args as Record<string, unknown>) ?? {},
      };
    }
    if (parsed.type === "reply") return { type: "reply" };
  } catch {
    // not JSON → fall through
  }
  return { type: "reply" };
}

export const PROPOSAL_INSTRUCTIONS = `You are an agent orchestrated by a deterministic harness.
You propose actions only; the harness decides. Respond with ONE JSON object only, no commentary, no markdown fences.
Choose exactly one of these shapes:
{"type":"goal_spec","spec":{"predicates":[{"id":"p1","weight":1,"op":"fact_verified","fact":"<tool>.<produced-key>"}]}}
{"type":"tool_call","tool":"<tool-name>","args":{...}}
{"type":"reply"}`;
