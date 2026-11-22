import { describe, it, expect } from "vitest";
import { parseYaml } from "./yaml.js";

describe("config.parseYaml", () => {
  it("detects `# extends: defaults` anywhere in leading comments (fixes F-02)", () => {
    const src = `# ~/.harriet/rules.yaml
# personal overrides
# extends: defaults
- id: spec-sync
  enabled: false
`;
    const parsed = parseYaml(src);
    expect(parsed.errors).toEqual([]);
    expect(parsed.hasLegacyExtendsDefaults).toBe(true);
    expect(parsed.value).toEqual([{ id: "spec-sync", enabled: false }]);
  });

  it("parses standard multi-line block YAML mappings, sequences, escapes, and nested lists", () => {
    const src = `version: 1
mode: observe
extends:
  - preset:safety
  - preset:verification
paths:
  source:
    - "src/**"
    - "packages/**/src/**"
limits:
  sameFailureLimit: 4
nestedList:
  -
    - itemA
    - itemB
  -
rules:
  - id: block-prod
    enabled: true
    allowBypassPermissions: false
    when:
      tool: Bash
      arg_match: "kubectl\\s+delete"
    then:
      action: gate_deny
      reason: "Blocked: \"prod\" \\\\ line1\\n\\t\\r"
      note: 'It''s single-quoted # literal'
`;
    const parsed = parseYaml(src);
    expect(parsed.errors).toEqual([]);
    expect(parsed.value).toMatchObject({
      version: 1,
      mode: "observe",
      extends: ["preset:safety", "preset:verification"],
      paths: { source: ["src/**", "packages/**/src/**"] },
      limits: { sameFailureLimit: 4 },
      nestedList: [["itemA", "itemB"], null],
    });
    const rule = (parsed.value as { rules: Array<{ then: Record<string, string> }> }).rules[0]!;
    expect(rule.then.reason).toBe('Blocked: "prod" \\ line1\n\t\r');
    expect(rule.then.note).toBe("It's single-quoted # literal");
  });

  it("parses JSON documents and flow values with nested quotes", () => {
    const json = JSON.stringify({
      version: 1,
      mode: "enforce",
      extends: ["safety"],
      rules: [{ id: "r1", when: { tool: "Bash", arg_match: "rm\\s+-rf" }, then: { action: "gate_deny", reason: "no" } }],
    });
    const parsed = parseYaml(json);
    expect(parsed.errors).toEqual([]);
    expect((parsed.value as { version: number }).version).toBe(1);

    const flow = parseYaml(`- id: f\n  when: { tool: "Bash", list: ['a, "b"', 'c''d'] }\n  then: { action: log_only }\n`);
    expect(flow.errors).toEqual([]);
  });

  it("handles flow arrays, single quotes, null/tilde, empty blocks, and inline comments", () => {
    const src = `version: 1 # comment
mode: enforce
emptyBlock:
detection:
  locales: ['en', 'it'] # trailing
  extra: ~
  empty: null
  url: "https://example.com#frag"
rules: []
`;
    const parsed = parseYaml(src);
    expect(parsed.errors).toEqual([]);
    expect(parsed.value).toEqual({
      version: 1,
      mode: "enforce",
      emptyBlock: null,
      detection: {
        locales: ["en", "it"],
        extra: null,
        empty: null,
        url: "https://example.com#frag",
      },
      rules: [],
    });
  });

  it("reports line-numbered syntax errors cleanly across block and flow edge cases", () => {
    expect(parseYaml(`rules:\n  - id: broken\n    when: { tool: "Bash"\n    then: { action: log_only }\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: "unterminated\n`).errors.some((e) => e.includes("unterminated"))).toBe(true);
    expect(parseYaml(`key: 'unterminated\n`).errors.some((e) => e.includes("unterminated"))).toBe(true);
    expect(parseYaml(`bare line without colon\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`[1, 2`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: { badEntry }\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: { a: "unterminated" ]\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: [1, 2\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: { a: 1 }}\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`key: [1]]\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`a: 1\n  b: 2\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`- a\n  - b\n`).errors.length).toBeGreaterThan(0);
    expect(parseYaml(`a: 1\n- x\n`).errors.length).toBeGreaterThan(0);
  });

  it("handles empty or comment-only files", () => {
    expect(parseYaml("\n# just comments\n")).toEqual({
      value: null,
      errors: [],
      hasLegacyExtendsDefaults: false,
    });
  });
});
