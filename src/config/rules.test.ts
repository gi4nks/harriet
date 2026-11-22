import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { loadHarrietConfig, loadRuleConfig, type RuleConfigIo } from "./rules.js";

function memoryIo(files: Record<string, string>): RuleConfigIo {
  return {
    existsSync: (path) => Object.hasOwn(files, path),
    readFileSync: (path) => {
      const value = files[path];
      if (value === undefined) throw new Error(`missing fixture: ${path}`);
      return value;
    },
  };
}

const globalRules = `# ~/.config/harriet/config.yaml
# extends: defaults
- id: tests-sync
  enabled: false
- id: personal-rule
  when: { tool: "Bash", arg_match: "deploy prod" }
  then: { action: gate_deny, reason: "review production deploys" }
`;

describe("loadHarrietConfig / loadRuleConfig", () => {
  it("layers project overrides over XDG global rules and built-in presets", () => {
    const globalPath = join("/home/test", ".config", "harriet", "config.yaml");
    const projectPath = join("/repo", ".harriet.yaml");
    const config = loadHarrietConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      env: {},
      io: memoryIo({
        [globalPath]: globalRules,
        [projectPath]: `version: 1
mode: observe
detection:
  locales: ["en", "it"]
rules:
  - id: personal-rule
    when: { tool: "Bash", arg_match: "deploy staging" }
    then: { action: gate_deny, reason: "review staging deploys" }
  - id: local-rule
    when: { tool: "Bash", arg_match: "make release" }
    then: { action: inject_nudge, text: "Check release notes" }
`,
      }),
    });

    expect(config.errors).toEqual([]);
    expect(config.sources).toEqual([globalPath, projectPath]);
    expect(config.config.mode).toBe("observe");
    expect(config.config.detection.locales).toEqual(["en", "it"]);
    expect(config.rules.some((rule) => rule.id === "tests-sync")).toBe(false);
    expect(config.rules.find((rule) => rule.id === "personal-rule")?.then.reason).toBe("review staging deploys");
    expect(config.rules.some((rule) => rule.id === "local-rule")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "deny-force-push")).toBe(true);
  });

  it("supports legacy ~/.harriet/rules.yaml fallback and project .harriet.json / rules.yaml", () => {
    const legacyGlobal = join("/home/test", ".harriet", "rules.yaml");
    const projectJson = join("/repo", ".harriet.json");
    const config = loadRuleConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      env: {},
      io: memoryIo({
        [legacyGlobal]: globalRules,
        [projectJson]: JSON.stringify({
          version: 1,
          rules: [{ id: "json-rule", when: { band: "NUDGE" }, then: { action: "log_only" } }],
        }),
      }),
    });

    expect(config.errors).toEqual([]);
    expect(config.sources).toEqual([legacyGlobal, projectJson]);
    expect(config.rules.some((rule) => rule.id === "json-rule")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "deny-destructive-shell")).toBe(true);
  });

  it("prefers .harriet.yaml when both .harriet.yaml and rules.yaml exist", () => {
    const config = loadRuleConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      env: {},
      io: memoryIo({
        [join("/repo", ".harriet.yaml")]: `- id: preferred\n  when: { band: PASS }\n  then: { action: log_only }\n`,
        [join("/repo", "rules.yaml")]: `- id: fallback\n  when: { band: PASS }\n  then: { action: log_only }\n`,
      }),
    });
    expect(config.sources).toEqual([join("/repo", ".harriet.yaml")]);
    expect(config.rules.some((rule) => rule.id === "preferred")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "fallback")).toBe(false);
  });
});
