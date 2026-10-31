import { describe, it, expect, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { runCli, collectForEvent } from "./harriet.js";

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

  it("collectForEvent skips git on pre_bash and warms cache on stop", () => {
    let gitCalls = 0;
    let cached: string | null = null;
    const io = {
      execSync: (cmd: string) => {
        gitCalls++;
        return cmd.includes("status") ? " M src/a.ts\u0000" : "5\t0\tsrc/a.ts\n";
      },
      existsSync: (p: string) => p === "/tmp/ledger.jsonl" || p === "/repo/docs/specs",
      readFileSync: () => JSON.stringify({ session: "s", event: "tool_result", tool: "edit" }),
    };
    const cacheIo = {
      existsSync: () => cached !== null,
      mkdirSync: () => undefined,
      readFileSync: () => cached ?? "",
      writeFileSync: (_p: string, data: string) => { cached = data; },
    };
    const opts = { io, cacheIo, ledgerPath: "/tmp/ledger.jsonl", cacheRoot: "/tmp/cache" };

    const pre = collectForEvent({ session_id: "s", cwd: "/repo", tool_name: "Bash", tool_input: { command: "ls" } }, "pre_bash", opts);
    expect(gitCalls).toBe(0);
    expect(pre.editsSinceTest).toBe(1);
    expect(cached).toBeNull();

    const stop = collectForEvent({ session_id: "s", cwd: "/repo", last_assistant_message: "done" }, "stop", opts);
    expect(gitCalls).toBe(3);
    expect(stop.specsPresent).toBe(true);
    expect(cached).not.toBeNull();

    const prompt = collectForEvent({ session_id: "s", cwd: "/repo", prompt: "fix parser" }, "prompt", opts);
    expect(gitCalls).toBe(3); // served from warm cache without extra git calls
    expect(prompt.specsPresent).toBe(true);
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

  it("fails safely when effective rules are invalid or policy loading throws", () => {
    const invalid = runCli(["rules"], "", {
      policyLoader: () => ({ rules: [], errors: ["bad policy"], sources: ["project"] }),
    });
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stdout).toContain("Invalid policy: bad policy");

    const thrown = runCli(["rules"], "", { policyLoader: () => { throw new Error("unreadable"); } });
    expect(thrown.exitCode).toBe(1);
    expect(thrown.stdout).toContain("Unable to load policy: unreadable");
  });

  it("returns an empty status for an empty ledger and a safe message when ledger reading fails", () => {
    expect(runCli(["status"], "", { ledgerRows: () => [] })).toEqual({
      stdout: "No Harriet interventions recorded today.\n",
      exitCode: 0,
    });
    const failed = runCli(["log"], "", { ledgerRows: () => { throw new Error("unreadable"); } });
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toContain("Unable to read Harriet ledger: unreadable");
  });

  it("reports an unreadable explicit rules file without crashing", () => {
    const out = runCli(["lint", "/path/that/does/not/exist/harriet.yaml"], "", deps);
    expect(out.exitCode).toBe(1);
    expect(out.stdout).toContain("cannot read rules file");
  });

  it("fails open when the policy source itself is invalid", () => {
    const out = runCli(["on", "prompt"], JSON.stringify({ prompt: "hello", cwd: "/repo" }), {
      policyLoader: () => ({ rules: [], errors: ["invalid source"], sources: ["project"] }),
    });
    expect(out.exitCode).toBe(0);
    expect(JSON.parse(out.stdout)).toEqual({});
  });

  it("starts the real CLI entry point and writes a safe JSON response", () => {
    const cwd = resolve(fileURLToPath(new URL("../..", import.meta.url)));
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli/harriet.ts", "--help"], {
      cwd,
      encoding: "utf8",
      input: "",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
    expect(result.stderr).toBe("");
  });
});
