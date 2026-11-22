import { describe, it, expect } from "vitest";
import { lintRulesText } from "./lint.js";

const CLEAN = `- id: a
  when: { tool: "Bash", arg_match: "cat\\s+.*\\.env" }
  then: { action: gate_deny, reason: "secrets" }
- id: b
  when: { band: ambiguous, has_deictic: true }
  then: { action: inject_nudge, text: "ask" }
`;

describe("lint — E3", () => {
  it("a conformant table lints clean", () => {
    const report = lintRulesText(CLEAN);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
  });

  it("lints a full declarative YAML config clean", () => {
    const cfg = `version: 1
mode: enforce
extends:
  - preset:safety
  - preset:verification
rules:
  - id: custom
    when:
      tool: Bash
      arg_match: "kubectl\\s+delete"
    then:
      action: gate_deny
      reason: "no"
`;
    expect(lintRulesText(cfg)).toEqual({ ok: true, issues: [] });
  });

  it("rejects a non-commutative pair (same `when`, different action)", () => {
    const source = `- id: deny-deploy
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_deny, reason: "no" }
- id: dry-deploy
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "make deploy --dry-run" }
`;
    const report = lintRulesText(source);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.includes("non-commutative") && i.includes("deny-deploy") && i.includes("dry-deploy"))).toBe(true);
  });

  it("surfaces parse errors, duplicate ids, unknown keys, and invalid regexes", () => {
    const source = `- id: dup
  when: { band: ambiguous }
  then: { action: inject_nudge, text: "x" }
- id: dup
  when: { band: ambiguous }
  then: { action: inject_nudge, text: "y" }
- id: typo
  when: { tools: "Bash", arg_match: "[" }
  then: { action: gate_deny, reason: "x" }
- id: broken
  when: { band: ambiguous
  then: { action: inject_nudge }
`;
    const report = lintRulesText(source);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.includes("duplicate id: dup"))).toBe(true);
    expect(report.issues.some((i) => i.includes('unknown `when` key "tools"'))).toBe(true);
    expect(report.issues.some((i) => i.includes("invalid arg_match regex"))).toBe(true);
    expect(report.issues.some((i) => i.includes("when"))).toBe(true);
  });
});
