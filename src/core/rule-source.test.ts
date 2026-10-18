import { describe, expect, it } from "vitest";
import { resolveRuleSource } from "./rule-source.js";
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
});
