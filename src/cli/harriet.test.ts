import { describe, it, expect, vi } from "vitest";
import { runCli } from "./harriet.js";

const RULES = `- id: deny
  when: { tool: "Bash", arg_match: "rm\\s+-rf" }
  then: { action: gate_deny, reason: "nope" }
`;
const deps = { rulesText: RULES, collect: () => ({}) as never, now: "2026-09-17T00:00:00.000Z" };

describe("harriet CLI (codex shim)", () => {
  it("emits a decision:block JSON for a denied pre_tool command", () => {
    const res = runCli(["on", "pre_bash"], JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, session_id: "s", cwd: "/tmp" }), deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ decision: "block", reason: "nope" });
  });

  it("passes a benign prompt with valid JSON on stdout", () => {
    const res = runCli(["on", "prompt"], JSON.stringify({ prompt: "ciao", session_id: "s", cwd: "/tmp" }), deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it("resolves policy using the project cwd supplied by Codex", () => {
    const policyLoader = vi.fn(() => ({ rules: [], errors: [], sources: ["built-ins"] }));
    const res = runCli(
      ["on", "prompt"],
      JSON.stringify({ prompt: "ciao", session_id: "s", cwd: "/repo/project" }),
      { ...deps, policyLoader },
    );
    expect(res.exitCode).toBe(0);
    expect(policyLoader).toHaveBeenCalledWith("/repo/project");
  });

  it("observe mode records policy candidates without enforcing them", () => {
    const res = runCli(
      ["on", "prompt"],
      JSON.stringify({ prompt: "sistemalo", session_id: "s", cwd: "/tmp" }),
      { ...deps, observeOnly: true },
    );
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it("routes unknown events to a safe pass", () => {
    expect(JSON.parse(runCli(["on", "weird"], "{}", deps).stdout)).toEqual({});
  });

  it("never crashes the host on malformed stdin", () => {
    const res = runCli(["on", "prompt"], "not-json{", deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it("requires an `on <event>` invocation", () => {
    const res = runCli(["--help"], "", deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });
});

describe("harriet CLI — lint (E3)", () => {
  it("lints a clean table with ok:true", () => {
    const res = runCli(["lint"], "ignored", { rulesText: "- id: a\n  when: { band: ambiguous }\n  then: { action: inject_nudge, text: \"x\" }\n" });
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ ok: true, issues: [] });
  });

  it("rejects a non-commutative pair with exit code 1", () => {
    const source = `- id: deny
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_deny, reason: "no" }
- id: dry
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "x" }
`;
    const res = runCli(["lint"], "ignored", { rulesText: source });
    expect(res.exitCode).toBe(1);
    const report = JSON.parse(res.stdout) as { ok: boolean; issues: string[] };
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.includes("non-commutative"))).toBe(true);
  });

  it("falls back to the rules loader when no rulesText is provided", () => {
    const res = runCli(["lint"], "ignored", { rulesLoader: () => "- id: a\n  when: { band: ambiguous }\n  then: { action: inject_nudge, text: \"x\" }\n" });
    expect(res.exitCode).toBe(0);
  });

  it("prints the effective rule IDs, conditions, actions, and source", () => {
    const res = runCli(["rules"], "", {
      policyLoader: () => ({
        rules: [{ id: "project-check", when: { tool: "Bash", arg_match: "deploy" }, then: { action: "gate_deny", reason: "review" } }],
        errors: [],
        sources: ["built-in defaults", "/repo/.harriet.yaml"],
      }),
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("Policy sources: built-in defaults -> /repo/.harriet.yaml");
    expect(res.stdout).toContain("project-check | when tool=\"Bash\" AND arg_match=\"deploy\" | then gate_deny");
  });

  it("shows the latest 15 non-pass ledger entries", () => {
    const row = (n: number, action: string) => ({
      ts: `2026-09-17T10:00:${String(n).padStart(2, "0")}.000Z`,
      host: "codex",
      session: "s",
      event: action === "pass" ? "pre_tool" : "turn",
      band: "PASS",
      action,
      bytes_injected: 0,
      rule_id: action === "pass" ? undefined : `rule-${n}`,
    });
    const rows = Array.from({ length: 40 }, (_, i) => row(i, i % 2 ? "inject_nudge" : "pass"));
    const res = runCli(["log"], "", { ledgerRows: () => rows });
    const lines = res.stdout.trim().split("\n");
    expect(res.exitCode).toBe(0);
    expect(lines).toHaveLength(15);
    expect(res.stdout).not.toContain("-> pass");
    expect(res.stdout).toContain("rule-39");
    expect(res.stdout).not.toContain("rule-9 ");
  });
});
