import { describe, expect, it } from "vitest";
import { resolveRuleLayers, resolveRuleSource } from "./rule-source.js";
import { DEFAULT_RULES_SOURCE } from "./defaults.js";

describe("resolveRuleSource", () => {
  it("extends built-ins even when `# extends: defaults` follows header comments (F-02)", () => {
    const result = resolveRuleSource(`# ~/.harriet/rules.yaml
# extends: defaults
- id: test-after-edits
  when: { edits_since_test_gte: 2 }
  then: { action: inject_nudge, text: "Custom reminder" }
- id: my-rule
  when: { band: nudge }
  then: { action: log_only }
`);
    expect(result.errors).toEqual([]);
    expect(result.rules).toHaveLength(11);
    expect(result.rules.find((rule) => rule.id === "test-after-edits")?.then.text).toBe("Custom reminder");
    expect(result.rules.some((rule) => rule.id === "my-rule")).toBe(true);
    expect(result.rules.some((rule) => rule.id === "deny-destructive-shell")).toBe(true);
  });

  it("keeps replacement semantics without the directive", () => {
    const result = resolveRuleSource(`- id: only
  when: { band: nudge }
  then: { action: log_only }
`);
    expect(result.rules.map((rule) => rule.id)).toEqual(["only"]);
    expect(DEFAULT_RULES_SOURCE).toContain("deny-destructive-shell");
  });

  it("allows a disabled-only override to remove a built-in rule", () => {
    const result = resolveRuleSource(`# extends: defaults
- id: tests-sync
  enabled: false
`);
    expect(result.errors).toEqual([]);
    expect(result.rules.some((rule) => rule.id === "tests-sync")).toBe(false);
    expect(result.rules.some((rule) => rule.id === "deny-destructive-shell")).toBe(true);
  });

  it("layers project overrides over the effective global policy and supports re-enabling preset rules", () => {
    const result = resolveRuleLayers({
      globalSource: `# ~/.config/harriet/config.yaml
# extends: defaults
- id: tests-sync
  enabled: false
- id: localizable
  when: { band: NUDGE }
  then: { action: log_only }
`,
      projectSource: `- id: tests-sync
  enabled: true
- id: localizable
  when: { band: GATE }
  then: { action: inject_nudge, text: "Project-specific guidance" }
- id: project-only
  when: { band: PASS }
  then: { action: log_only }
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.rules.some((rule) => rule.id === "tests-sync")).toBe(true);
    expect(result.rules.find((rule) => rule.id === "localizable")?.when.band).toBe("GATE");
    expect(result.rules.some((rule) => rule.id === "project-only")).toBe(true);
    expect(result.rules.some((rule) => rule.id === "deny-force-push")).toBe(true);
  });
});
