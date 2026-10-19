import { describe, expect, it } from "vitest";
import { resolveRuleLayers, resolveRuleSource } from "./rule-source.js";
import { DEFAULT_RULES_SOURCE } from "./defaults.js";

describe("resolveRuleSource", () => {
  it("extends built-ins and permits overriding a built-in by id", () => {
    const result = resolveRuleSource(`# extends: defaults
- id: clarify-deictic
  when: { band: ambiguous }
  then: { action: inject_nudge, text: "My wording" }
- id: my-rule
  when: { band: nudge }
  then: { action: log_only }
`);
    expect(result.errors).toEqual([]);
    expect(result.rules).toHaveLength(14);
    expect(result.rules.find((rule) => rule.id === "clarify-deictic")?.then.text).toBe("My wording");
    expect(result.rules.some((rule) => rule.id === "my-rule")).toBe(true);
  });

  it("keeps replacement semantics without the directive", () => {
    const result = resolveRuleSource(`- id: only
  when: { band: nudge }
  then: { action: log_only }
`);
    expect(result.rules.map((rule) => rule.id)).toEqual(["only"]);
    expect(DEFAULT_RULES_SOURCE).toContain("clarify-deictic");
  });

  it("allows a disabled-only override to remove a built-in rule", () => {
    const result = resolveRuleSource(`# extends: defaults
- id: spec-sync
  enabled: false
`);
    expect(result.errors).toEqual([]);
    expect(result.rules.some((rule) => rule.id === "spec-sync")).toBe(false);
    expect(result.rules.some((rule) => rule.id === "deny-secrets")).toBe(true);
  });

  it("layers project overrides over the effective global policy", () => {
    const result = resolveRuleLayers({
      globalSource: `# extends: defaults
- id: spec-sync
  enabled: false
- id: localizable
  when: { band: NUDGE }
  then: { action: log_only }
`,
      projectSource: `- id: localizable
  when: { band: GATE }
  then: { action: inject_nudge, text: "Project-specific guidance" }
- id: project-only
  when: { band: PASS }
  then: { action: log_only }
`,
    });
    expect(result.errors).toEqual([]);
    expect(result.rules.some((rule) => rule.id === "spec-sync")).toBe(false);
    expect(result.rules.find((rule) => rule.id === "localizable")?.when.band).toBe("GATE");
    expect(result.rules.some((rule) => rule.id === "project-only")).toBe(true);
    expect(result.rules.some((rule) => rule.id === "deny-force-push")).toBe(true);
  });
});
