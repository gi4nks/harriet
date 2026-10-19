import { describe, expect, it } from "vitest";
import { loadRuleConfig, type RuleConfigIo } from "./rules.js";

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

const globalRules = `# extends: defaults
- id: spec-sync
  enabled: false
- id: personal-rule
  when: { tool: "Bash", arg_match: "deploy prod" }
  then: { action: gate_deny, reason: "review production deploys" }
`;

describe("loadRuleConfig", () => {
  it("layers project overrides on global rules and built-ins", () => {
    const config = loadRuleConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      io: memoryIo({
        "/home/test/.harriet/rules.yaml": globalRules,
        "/repo/.harriet.yaml": `- id: personal-rule
  when: { tool: "Bash", arg_match: "deploy staging" }
  then: { action: gate_deny, reason: "review staging deploys" }
- id: local-rule
  when: { tool: "Bash", arg_match: "make release" }
  then: { action: inject_nudge, text: "Check release notes" }
`,
      }),
    });

    expect(config.errors).toEqual([]);
    expect(config.sources).toEqual(["/home/test/.harriet/rules.yaml", "/repo/.harriet.yaml"]);
    expect(config.rules.some((rule) => rule.id === "spec-sync")).toBe(false);
    expect(config.rules.find((rule) => rule.id === "personal-rule")?.then.reason).toBe("review staging deploys");
    expect(config.rules.some((rule) => rule.id === "local-rule")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "deny-force-push")).toBe(true);
  });

  it("uses project rules.yaml as a compatibility filename and overlays defaults", () => {
    const config = loadRuleConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      io: memoryIo({
        "/repo/rules.yaml": `- id: project-rule
  when: { band: NUDGE }
  then: { action: log_only }
`,
      }),
    });
    expect(config.sources).toEqual(["/repo/rules.yaml"]);
    expect(config.rules.some((rule) => rule.id === "project-rule")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "deny-secrets")).toBe(true);
  });

  it("prefers .harriet.yaml when both project policy filenames exist", () => {
    const config = loadRuleConfig({
      homeDir: "/home/test",
      cwd: "/repo",
      io: memoryIo({
        "/repo/.harriet.yaml": `- id: preferred
  when: { band: PASS }
  then: { action: log_only }
`,
        "/repo/rules.yaml": `- id: fallback
  when: { band: PASS }
  then: { action: log_only }
`,
      }),
    });
    expect(config.sources).toEqual(["/repo/.harriet.yaml"]);
    expect(config.rules.some((rule) => rule.id === "preferred")).toBe(true);
    expect(config.rules.some((rule) => rule.id === "fallback")).toBe(false);
  });
});
