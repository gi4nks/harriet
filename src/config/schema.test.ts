import { describe, it, expect } from "vitest";
import { parseConfigLayer, resolveHarrietConfig } from "./schema.js";

describe("config.schema", () => {
  it("parses declarative YAML config and overrides paths, detection, limits, storage, and rules", () => {
    const out = resolveHarrietConfig({
      projectSource: `version: 1
mode: observe
extends:
  - preset:safety
  - preset:verification
  - preset:spec-driven
paths:
  source: ["cmd/**", "internal/**"]
  specs: ["specs/**"]
detection:
  locales: ["en", "it"]
  substantiveDiffLines: 30
  testCommands: ["go\\\\s+test"]
limits:
  sameFailureLimit: 5
  nudgeBudgetBytes: 800
  factsCacheTtlMs: 5000
storage:
  stateDir: "/tmp/custom-ledger"
rules:
  - id: deny-force-push
    allowBypassPermissions: false
  - id: custom-block
    when:
      tool: Bash
      arg_match: "drop database"
    then:
      action: gate_deny
      reason: "no drops"
`,
    });

    expect(out.errors).toEqual([]);
    expect(out.config.mode).toBe("observe");
    expect(out.config.paths.source).toEqual(["cmd/**", "internal/**"]);
    expect(out.config.detection.locales).toEqual(["en", "it"]);
    expect(out.config.detection.substantiveDiffLines).toBe(30);
    expect(out.config.limits.sameFailureLimit).toBe(5);
    expect(out.config.limits.nudgeBudgetBytes).toBe(800);
    expect(out.config.storage.stateDir).toBe("/tmp/custom-ledger");
    expect(out.rules.some((r) => r.id === "spec-sync")).toBe(true);
    expect(out.rules.some((r) => r.id === "custom-block")).toBe(true);
    expect(out.rules.find((r) => r.id === "deny-force-push")?.allow_bypass_permissions).toBe(false);
  });

  it("allows project config to re-enable a globally disabled preset rule cleanly by ID", () => {
    const out = resolveHarrietConfig({
      globalSource: `# ~/.config/harriet/config.yaml
# extends: defaults
- id: tests-sync
  enabled: false
`,
      projectSource: `rules:
  - id: tests-sync
    enabled: true
`,
    });

    expect(out.errors).toEqual([]);
    expect(out.rules.some((r) => r.id === "tests-sync")).toBe(true);
  });

  it("rejects unknown top-level/nested keys, bad types, unsupported locales, and invalid regexes", () => {
    const bad = parseConfigLayer(`version: 2
bogusKey: true
mode: invalid
paths:
  unknownPath: ["a"]
detection:
  locales: ["fr"]
  substantiveDiffLines: -1
  testCommands: ["["]
limits:
  nudgeBudgetBytes: 0
  unknownLimit: 5
storage:
  unknownStorage: "/x"
rules:
  - id: bad
    extraKey: 1
    when: { tool: Bash }
    then: { action: log_only }
`);

    expect(bad.errors.some((e) => e.includes("unsupported config version"))).toBe(true);
    expect(bad.errors.some((e) => e.includes('unknown config key "bogusKey"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes("mode must be"))).toBe(true);
    expect(bad.errors.some((e) => e.includes('unknown paths key "unknownPath"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes("unsupported locales: fr"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("substantiveDiffLines"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("invalid regex"))).toBe(true);
    expect(bad.errors.some((e) => e.includes("limits.nudgeBudgetBytes"))).toBe(true);
    expect(bad.errors.some((e) => e.includes('unknown limits key "unknownLimit"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes('unknown storage key "unknownStorage"'))).toBe(true);
    expect(bad.errors.some((e) => e.includes("unknown key `extraKey`"))).toBe(true);
  });

  it("errors when attempting to enable an unknown rule without when/then or malformed config blocks", () => {
    const out = resolveHarrietConfig({
      projectSource: `rules:
  - id: does-not-exist
    enabled: true
`,
    });
    expect(out.errors.some((e) => e.includes("unknown rule"))).toBe(true);

    const badTypes = parseConfigLayer(`extends: "safety"
paths: "not-object"
detection: "not-object"
limits: "not-object"
storage:
  stateDir: 123
  cacheDir: 456
rules: "not-array"
`);
    expect(badTypes.errors.length).toBeGreaterThanOrEqual(6);
  });
});
