import { describe, it, expect } from "vitest";
import { lintRulesText } from "./lint.js";

const CLEAN = `- id: a
  when: { tool: "Bash", arg_match: "cat\\s+.*\\.env" }
  then: { action: gate_deny, reason: "secrets" }
- id: b
  when: { band: ambiguous, has_deictic: true }
  then: { action: inject_nudge, text: "ask" }
`;

describe("lint — E3 (G-3 codex trust & merge semantics)", () => {
  it("a conformant table lints clean", () => {
    const report = lintRulesText(CLEAN);
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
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

  it("surfaces parse errors and duplicate ids", () => {
    const source = `- id: dup
  when: { band: ambiguous }
  then: { action: inject_nudge, text: "x" }
- id: dup
  when: { band: ambiguous }
  then: { action: inject_nudge, text: "y" }
- id: broken
  when: { band: ambiguous
  then: { action: inject_nudge }
`;
    const report = lintRulesText(source);
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.includes("duplicate id: dup"))).toBe(true);
    expect(report.issues.some((i) => i.includes("broken") && i.includes("when"))).toBe(true);
  });
});