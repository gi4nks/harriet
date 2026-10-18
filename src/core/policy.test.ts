import { describe, it, expect } from "vitest";
import { parseRules, evaluate, evaluateTool, lintRules, ENFORCEMENT, type TurnFacts, type Rule } from "./policy.js";

const baseFacts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  promptTokenCount: 5,
  verbClass: null,
  hasDeictic: false,
  deicticAntecedentInLast3: null,
  diffSize: 0,
  touchedPaths: [],
  specTouched: false,
  specUntouched: true,
  sessionHistory: [],
  sameFailureCount: null,
  editsSinceTest: null,
  artifactHasStructuredAnalysis: null,
  artifactMissingHtml: null,
  srcChangedWithoutSpec: false,
  substantive: false,
  ...over,
});

const SAMPLE = `# rules.yaml — shape, not final content
- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, obligation: "update docs/specs/SPEC-* + changelog" }
- id: clarify-deictic
  when: { band: REQUIRE, len_lt: 8, has_deictic: true }
  then: { action: inject_nudge, text_ref: "templates/ask-one-question.md" }
- id: feature-report
  when: { intent: analyze|design, structured_output: true }
  then: { action: inject_nudge, text_ref: "templates/html-report.md" }
`;

describe("policy.parseRules", () => {
  it("parses the design-doc sample into three rules", () => {
    const { rules, errors } = parseRules(SAMPLE);
    expect(errors).toEqual([]);
    expect(rules.map((r) => r.id)).toEqual(["spec-sync", "clarify-deictic", "feature-report"]);
    expect(rules[0]!.when).toEqual({ touched: "src/**", substantive: true, spec_untouched: true });
    expect(rules[0]!.then).toEqual({ action: "stop_veto", obligation: "update docs/specs/SPEC-* + changelog" });
    expect(rules[1]!.when).toEqual({ band: "REQUIRE", len_lt: 8, has_deictic: true });
    expect(rules[2]!.when.intent).toBe("analyze|design");
  });

  it("ignores comments and blank lines", () => {
    const { rules, errors } = parseRules("\n\n# only a comment\n   \n");
    expect(rules).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("reports structured errors for an unbalanced flow map and drops that rule", () => {
    const src = `- id: broken
  when: { touched: "src/**"
  then: { action: stop_veto }
- id: ok
  when: { has_deictic: true }
  then: { action: log_only }
`;
    const { rules, errors } = parseRules(src);
    expect(errors.some((e) => e.includes("broken"))).toBe(true);
    expect(rules.map((r) => r.id)).toEqual(["ok"]);
  });

  it("reports an error for a flow line with no current rule", () => {
    const { errors } = parseRules(`when: { has_deictic: true }\n`);
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe("policy.evaluate", () => {
  const { rules } = parseRules(SAMPLE);

  it("clarify-deictic emits inject_nudge with per-host strengths", () => {
    const actions = evaluate("REQUIRE", baseFacts({ hasDeictic: true, promptTokenCount: 3, deicticAntecedentInLast3: false }), rules, { sessionId: "s", turnId: 1 });
    expect(actions).toHaveLength(1);
    expect(actions[0]!.kind).toBe("inject_nudge");
    expect(actions[0]!.ruleId).toBe("clarify-deictic");
    expect(actions[0]!.textRef).toBe("templates/ask-one-question.md");
    expect(actions[0]!.dedupeKey).toBe("clarify-deictic|s");
    expect(actions[0]!.enforcement).toEqual(ENFORCEMENT.inject_nudge);
    expect(actions[0]!.enforcement.opencode).toBe("anchor-nudge");
  });

  it("does not fire when has_deictic is false", () => {
    const actions = evaluate("PASS", baseFacts({ hasDeictic: false }), rules);
    expect(actions.map((a) => a.ruleId)).not.toContain("clarify-deictic");
  });

  it("feature-report fires on analyze intent + structured output", () => {
    const actions = evaluate("NUDGE", baseFacts({ verbClass: "analyze", artifactHasStructuredAnalysis: true }), rules);
    expect(actions.some((a) => a.ruleId === "feature-report")).toBe(true);
  });

  it("feature-report does not fire when the artifact fact is unknown (fail-open)", () => {
    const actions = evaluate("NUDGE", baseFacts({ verbClass: "analyze", artifactHasStructuredAnalysis: null }), rules);
    expect(actions.some((a) => a.ruleId === "feature-report")).toBe(false);
  });

  it("spec-sync yields stop_veto with codex block / opencode anchor-nudge", () => {
    const actions = evaluate("GATE", baseFacts({ touchedPaths: ["src/recovery/controller.ts"], substantive: true, specUntouched: true, specTouched: false }), rules);
    const veto = actions.find((a) => a.ruleId === "spec-sync");
    expect(veto).toBeDefined();
    expect(veto!.kind).toBe("stop_veto");
    expect(veto!.obligation).toContain("SPEC");
    expect(veto!.enforcement.codex).toBe("block");
    expect(veto!.enforcement.opencode).toBe("anchor-nudge");
  });

  it("spec-sync is blocked by glob: docs-only change does not match src/**", () => {
    const actions = evaluate("GATE", baseFacts({ touchedPaths: ["docs/tutorial.md"], substantive: true, specUntouched: true }), rules);
    expect(actions.some((a) => a.ruleId === "spec-sync")).toBe(false);
  });

  it("dedupe skips a rule already emitted once for the session", () => {
    const facts = baseFacts({ hasDeictic: true, promptTokenCount: 3, deicticAntecedentInLast3: false });
    const emitted = new Set<string>(["clarify-deictic|s"]);
    const actions = evaluate("REQUIRE", facts, rules, { sessionId: "s", turnId: 1, emitted });
    expect(actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });

  it("tool-gate actions are NOT session-deduped (each call is enforced)", () => {
    const gate: Rule[] = [{ id: "deny", when: { tool: "Bash", arg_match: "rm" }, then: { action: "gate_deny", reason: "dangerous" } }];
    const first = evaluateTool({ tool: "Bash", args: { command: "rm -rf /" } }, gate);
    const second = evaluateTool({ tool: "Bash", args: { command: "rm -rf /" } }, gate, { emitted: new Set([first[0]!.dedupeKey]) });
    expect(second).toHaveLength(1);
  });

  it("gate deny beats rewrite within the tool category", () => {
    const gate: Rule[] = [
      { id: "rewrite", when: { intent: "fix" }, then: { action: "gate_rewrite", reason: "sanitize" } },
      { id: "deny", when: { intent: "fix" }, then: { action: "gate_deny", reason: "dangerous" } },
    ];
    const actions = evaluate("GATE", baseFacts({ verbClass: "fix" }), gate);
    expect(actions).toHaveLength(1);
    expect(actions[0]!.ruleId).toBe("deny");
  });
});

describe("policy.ENFORCEMENT", () => {
  it("require_clarify can only block on codex (UC-1 ranking)", () => {
    expect(ENFORCEMENT.require_clarify.codex).toBe("block");
    expect(ENFORCEMENT.require_clarify.pi).toBe("anchor-nudge");
    expect(ENFORCEMENT.require_clarify.opencode).toBe("anchor-nudge");
  });
  it("gate actions block on every host", () => {
    for (const kind of ["gate_deny", "gate_rewrite"] as const) {
      expect(ENFORCEMENT[kind]).toEqual({ codex: "block", opencode: "block", pi: "block" });
    }
  });
  it("log_only always passes", () => {
    expect(ENFORCEMENT.log_only).toEqual({ codex: "pass", opencode: "pass", pi: "pass" });
  });
});

describe("policy.lintRules", () => {
  it("accepts a clean rule table", () => {
    const { rules } = parseRules(SAMPLE);
    expect(lintRules(rules)).toEqual([]);
  });
  it("rejects duplicate ids", () => {
    const issues = lintRules([
      { id: "dup", when: { has_deictic: true }, then: { action: "log_only" } },
      { id: "dup", when: { substantive: true }, then: { action: "log_only" } },
    ]);
    expect(issues.some((i) => /duplicate id/i.test(i))).toBe(true);
  });
  it("rejects an unknown action kind", () => {
    const issues = lintRules([{ id: "x", when: { substantive: true }, then: { action: "make_coffee" as never } }]);
    expect(issues.some((i) => /unknown action/i.test(i))).toBe(true);
  });
  it("rejects a blocking rule with an always-true when", () => {
    const issues = lintRules([{ id: "nuke", when: {}, then: { action: "stop_veto" } }]);
    expect(issues.some((i) => /always/i.test(i))).toBe(true);
  });
  it("rejects a non-commutative deny+rewrite on the same condition", () => {
    const issues = lintRules([
      { id: "d", when: { intent: "fix" }, then: { action: "gate_deny", reason: "x" } },
      { id: "r", when: { intent: "fix" }, then: { action: "gate_rewrite", reason: "y" } },
    ]);
    expect(issues.some((i) => /non-commutative/i.test(i))).toBe(true);
  });
});
