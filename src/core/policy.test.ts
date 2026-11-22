import { describe, it, expect } from "vitest";
import { parseRules, evaluate, evaluateTool, lintRules, ENFORCEMENT, type TurnFacts, type Rule } from "./policy.js";

const baseFacts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  promptTokenCount: 5,
  verbClass: null,
  hasDeictic: false,
  deicticAntecedentInLast3: null,
  diffSize: 0,
  touchedPaths: [],
  sourceTouched: false,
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
- id: spec-preflight
  when: { event: prompt, intent: fix|implement|add }
  then: { action: inject_nudge, dedupe_scope: none, text: "Before editing source, inspect the spec index and the relevant contract. Update that spec or create one if missing; for internal-only changes, record Spec impact: none." }
`;

describe("policy.parseRules", () => {
  it("parses flow-map and block YAML rules including per-event reminder scope", () => {
    const { rules, errors } = parseRules(SAMPLE);
    expect(errors).toEqual([]);
    expect(rules.map((r) => r.id)).toEqual(["spec-sync", "clarify-deictic", "feature-report", "spec-preflight"]);
    expect(rules[0]!.when).toEqual({ touched: "src/**", substantive: true, spec_untouched: true });
    expect(rules[0]!.then).toEqual({ action: "stop_veto", obligation: "update docs/specs/SPEC-* + changelog" });
    expect(rules[1]!.when).toEqual({ band: "REQUIRE", len_lt: 8, has_deictic: true });
    expect(rules[2]!.when.intent).toBe("analyze|design");
    expect(rules[3]!.then.dedupe_scope).toBe("none");
    expect(rules[3]!.when.event).toBe("prompt");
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
    expect(errors.length).toBeGreaterThan(0);
    expect(rules.some((r) => r.id === "ok")).toBe(true);
  });

  it("reports an error for a mapping with no rule list", () => {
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

  it("spec-preflight fires for each implementation prompt in the same session", () => {
    const first = evaluate("PASS", baseFacts({ verbClass: "implement" }), rules, { sessionId: "s", turnId: 1 });
    const second = evaluate("PASS", baseFacts({ verbClass: "fix" }), rules, {
      sessionId: "s",
      turnId: 2,
      emitted: new Set(["spec-preflight|s"]),
    });

    expect(first.find((a) => a.ruleId === "spec-preflight")?.text).toMatch(/inspect the spec index/i);
    expect(second.some((a) => a.ruleId === "spec-preflight")).toBe(true);
  });

  it("spec-sync yields stop_veto with codex block / opencode anchor-nudge", () => {
    const actions = evaluate("GATE", baseFacts({ touchedPaths: ["src/core/policy.ts"], substantive: true, specUntouched: true, specTouched: false }), rules);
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

  it("matches the complete fact condition surface when every fact is present", () => {
    const rule: Rule = {
      id: "all-facts",
      when: {
        event: "prompt", touched: "src/**", source_touched: true, substantive: true,
        spec_touched: true, spec_untouched: false, tests_touched: true,
        tests_untouched: false, change_log_touched: true, change_log_untouched: false,
        band: "PASS", len_lt: 10, len_gte: 2, has_deictic: true, intent: "fix|implement",
        structured_output: true, missing_html: true, completion_claim: true,
        verification_missing: true, same_failure_gte: 2, edits_since_test_gte: 1,
      },
      then: { action: "inject_nudge", text: "review" },
    };
    const actions = evaluate("PASS", baseFacts({
      touchedPaths: ["src/a.ts"], sourceTouched: true, substantive: true,
      specTouched: true, specUntouched: false, testsTouched: true, testsUntouched: false,
      changeLogTouched: true, changeLogUntouched: false,
      promptTokenCount: 5, hasDeictic: true, verbClass: "fix",
      artifactHasStructuredAnalysis: true, artifactMissingHtml: true,
      completionClaim: true, verificationMissing: true,
      sameFailureCount: 3, editsSinceTest: 2,
    }), [rule]);
    expect(actions.map((action) => action.ruleId)).toEqual(["all-facts"]);
  });

  it("fails closed for unavailable or mismatching facts in individual conditions", () => {
    const cases: Array<{ when: Rule["when"]; facts?: Partial<TurnFacts>; band?: "PASS" | "NUDGE" | "REQUIRE" | "GATE"; event?: "prompt" | "stop" }> = [
      { when: { event: "stop" } },
      { when: { touched: "src/**" }, facts: { touchedPaths: null } },
      { when: { touched: "src/**" }, facts: { touchedPaths: ["docs/a.md"] } },
      { when: { source_touched: true }, facts: { sourceTouched: false } },
      { when: { substantive: true }, facts: { substantive: false } },
      { when: { spec_touched: true }, facts: { specTouched: false } },
      { when: { spec_untouched: false }, facts: { specUntouched: true } },
      { when: { tests_touched: true }, facts: { testsTouched: false } },
      { when: { tests_untouched: false }, facts: { testsUntouched: true } },
      { when: { change_log_touched: true }, facts: { changeLogTouched: false } },
      { when: { change_log_untouched: false }, facts: { changeLogUntouched: true } },
      { when: { band: "GATE" }, band: "PASS" },
      { when: { len_lt: 3 }, facts: { promptTokenCount: 5 } },
      { when: { len_gte: 8 }, facts: { promptTokenCount: 5 } },
      { when: { has_deictic: true }, facts: { hasDeictic: false } },
      { when: { intent: "fix|implement" }, facts: { verbClass: null } },
      { when: { intent: "fix" }, facts: { verbClass: "analyze" } },
      { when: { structured_output: true }, facts: { artifactHasStructuredAnalysis: null } },
      { when: { missing_html: true }, facts: { artifactMissingHtml: false } },
      { when: { completion_claim: true }, facts: { completionClaim: false } },
      { when: { verification_missing: true }, facts: { verificationMissing: false } },
      { when: { same_failure_gte: 2 }, facts: { sameFailureCount: null } },
      { when: { edits_since_test_gte: 2 }, facts: { editsSinceTest: null } },
    ];
    for (const [index, testCase] of cases.entries()) {
      const actions = evaluate(testCase.band ?? "PASS", baseFacts(testCase.facts), [
        { id: `case-${index}`, when: testCase.when, then: { action: "inject_nudge" } },
      ], { event: testCase.event ?? "prompt" });
      expect(actions, JSON.stringify(testCase.when)).toEqual([]);
    }
  });

  it("matches tool args across file_path, CommandLine, and sparse JSON args", () => {
    const rules: Rule[] = [
      { id: "bad-tool-regex", when: { tool: "(", arg_match: "[" }, then: { action: "gate_deny" } },
      { id: "path-match", when: { tool: "Read|Edit", arg_match: "secret" }, then: { action: "gate_deny" } },
      { id: "json-args", when: { arg_match: "\"mode\":\"safe\"" }, then: { action: "gate_rewrite" } },
    ];
    expect(evaluateTool({ tool: "(", args: { command: "echo [" } }, rules).map((a) => a.ruleId)).toEqual(["bad-tool-regex"]);
    expect(evaluateTool({ tool: "Read", args: { file_path: "/secret.txt" } }, rules).map((a) => a.ruleId)).toEqual(["path-match"]);
    expect(evaluateTool({ tool: "Edit", args: { TargetFile: "/secret.txt" } }, rules).map((a) => a.ruleId)).toEqual(["path-match"]);
    expect(evaluateTool({ tool: "Custom", args: { mode: "safe" } }, rules).map((a) => a.ruleId)).toEqual(["json-args"]);
  });

  it("honors allow_bypass_permissions=false under permission_mode=bypassPermissions", () => {
    const rules: Rule[] = [
      { id: "bypassable", when: { tool: "Bash", arg_match: "rm" }, then: { action: "gate_deny", reason: "soft" } },
      { id: "strict", allow_bypass_permissions: false, when: { tool: "Bash", arg_match: "rm" }, then: { action: "gate_deny", reason: "hard" } },
    ];
    const actions = evaluateTool({ tool: "Bash", args: { command: "rm -rf /" }, permission_mode: "bypassPermissions" }, rules);
    expect(actions.map((a) => a.ruleId)).toEqual(["strict"]);
  });

  it("requires known failure and edit counts to satisfy tool thresholds", () => {
    const rules: Rule[] = [
      { id: "failures", when: { tool: "Bash", same_failure_gte: 3 }, then: { action: "gate_deny" } },
      { id: "edits", when: { tool: "Edit", edits_since_test_gte: 2 }, then: { action: "gate_deny" } },
    ];
    for (const count of [undefined, null, 2]) {
      expect(evaluateTool({ tool: "Bash", args: {}, sameFailureCount: count }, rules)).toEqual([]);
    }
    for (const count of [undefined, null, 1]) {
      expect(evaluateTool({ tool: "Edit", args: {}, editsSinceTest: count }, rules)).toEqual([]);
    }
    expect(evaluateTool({ tool: "Bash", args: {}, sameFailureCount: 3 }, rules)).toHaveLength(1);
    expect(evaluateTool({ tool: "Edit", args: {}, editsSinceTest: 2 }, rules)).toHaveLength(1);
  });
});

describe("policy.ENFORCEMENT", () => {
  it("require_clarify blocks only on codex", () => {
    expect(ENFORCEMENT.require_clarify.codex).toBe("block");
    expect(ENFORCEMENT.require_clarify["claude-code"]).toBe("anchor-nudge");
    expect(ENFORCEMENT.require_clarify.pi).toBe("anchor-nudge");
    expect(ENFORCEMENT.require_clarify.opencode).toBe("anchor-nudge");
    expect(ENFORCEMENT.require_clarify.antigravity).toBe("anchor-nudge");
  });
  it("gate actions block on every host", () => {
    for (const kind of ["gate_deny", "gate_rewrite"] as const) {
      expect(ENFORCEMENT[kind]).toEqual({
        codex: "block",
        "claude-code": "block",
        opencode: "block",
        pi: "block",
        antigravity: "block",
      });
    }
  });
  it("log_only always passes", () => {
    expect(ENFORCEMENT.log_only).toEqual({
      codex: "pass",
      "claude-code": "pass",
      opencode: "pass",
      pi: "pass",
      antigravity: "pass",
    });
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
  it("rejects unknown action, unknown when/then keys, and invalid regexes", () => {
    const issues = lintRules([
      { id: "x", when: { substantive: true }, then: { action: "make_coffee" as never } },
      { id: "y", when: { tools: "Bash" } as never, then: { action: "log_only", badKey: 1 } as never },
      { id: "z", when: { tool: "(", arg_match: "[" }, then: { action: "gate_deny" } },
    ]);
    expect(issues.some((i) => /unknown action/i.test(i))).toBe(true);
    expect(issues.some((i) => /unknown `when` key "tools"/.test(i))).toBe(true);
    expect(issues.some((i) => /unknown `then` key "badKey"/.test(i))).toBe(true);
    expect(issues.some((i) => /invalid tool regex/.test(i))).toBe(true);
    expect(issues.some((i) => /invalid arg_match regex/.test(i))).toBe(true);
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
