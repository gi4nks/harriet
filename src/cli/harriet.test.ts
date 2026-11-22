import { describe, it, expect, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, collectForEvent, readStdinForCommand, type CliFsIo } from "./harriet.js";

const RULES = `- id: deny
  when: { tool: "Bash", arg_match: "rm\\s+-rf" }
  then: { action: gate_deny, reason: "nope" }
`;
const deps = { rulesText: RULES, collect: () => ({}) as never, now: "2026-09-17T00:00:00.000Z" };

describe("harriet CLI — hook shim (on)", () => {
  it("emits a decision:block JSON for a denied codex pre_tool command", () => {
    const res = runCli(["on", "pre_bash"], JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf /" }, session_id: "s", cwd: "/tmp" }), deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ decision: "block", reason: "nope" });
  });

  it("routes --host claude-code and --host antigravity events cleanly", () => {
    const cc = runCli(
      ["on", "--host", "claude-code", "PreToolUse"],
      JSON.stringify({ session_id: "s", cwd: "/tmp", tool_name: "Bash", tool_input: { command: "rm -rf /" } }),
      deps,
    );
    expect(cc.exitCode).toBe(0);
    expect(JSON.parse(cc.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "nope",
      },
    });

    const agy = runCli(
      ["on", "--host=antigravity", "PreToolUse"],
      JSON.stringify({ conversationId: "s", workspacePaths: ["/tmp"], toolCall: { name: "run_command", args: { CommandLine: "rm -rf /" } } }),
      deps,
    );
    expect(agy.exitCode).toBe(0);
    expect(JSON.parse(agy.stdout)).toEqual({ decision: "deny", reason: "nope" });
  });

  it("passes a benign prompt with valid JSON on stdout", () => {
    const res = runCli(["on", "prompt"], JSON.stringify({ prompt: "hello", session_id: "s", cwd: "/tmp" }), deps);
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it("resolves policy using the project cwd supplied on stdin", () => {
    const policyLoader = vi.fn(() => ({ rules: [], errors: [], sources: ["built-ins"] }));
    const res = runCli(
      ["on", "prompt"],
      JSON.stringify({ prompt: "hello", session_id: "s", cwd: "/repo/project" }),
      { ...deps, policyLoader },
    );
    expect(res.exitCode).toBe(0);
    expect(policyLoader).toHaveBeenCalledWith("/repo/project");
  });

  it("observe mode records policy candidates without enforcing them", () => {
    const res = runCli(
      ["on", "prompt"],
      JSON.stringify({ prompt: "fix it", session_id: "s", cwd: "/tmp" }),
      { ...deps, observeOnly: true },
    );
    expect(JSON.parse(res.stdout)).toEqual({});
  });

  it("fails open with stderr diagnostic on malformed stdin or invalid policy", () => {
    const badJson = runCli(["on", "prompt"], "not-json{", deps);
    expect(badJson.exitCode).toBe(0);
    expect(JSON.parse(badJson.stdout)).toEqual({});
    expect(badJson.stderr).toContain("malformed JSON");

    const badPolicy = runCli(["on", "prompt"], JSON.stringify({ prompt: "hello", cwd: "/repo" }), {
      policyLoader: () => ({ rules: [], errors: ["invalid source"], sources: ["project"] }),
    });
    expect(badPolicy.exitCode).toBe(0);
    expect(JSON.parse(badPolicy.stdout)).toEqual({});
    expect(badPolicy.stderr).toContain("invalid policy");
  });

  it("routes unknown commands to safe {} pass while supporting --help and --version", () => {
    expect(JSON.parse(runCli(["unknown-cmd"], "", deps).stdout)).toEqual({});

    const help = runCli(["--help"], "", deps);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("harriet init");
    expect(help.stdout).toContain("harriet eval");
    expect(help.stdout).toContain("harriet doctor");

    const ver = runCli(["--version"], "", { ...deps, version: "0.1.0" });
    expect(ver.exitCode).toBe(0);
    expect(ver.stdout.trim()).toBe("0.1.0");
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
    expect(gitCalls).toBe(3);
    expect(prompt.specsPresent).toBe(true);
  });
});

describe("harriet CLI — DX commands (init, eval, doctor, rules, lint, log, stats)", () => {
  it("init creates starter .harriet.yaml or .harriet.json across hosts and validates args", () => {
    const files = new Map<string, string>();
    const fsIo: CliFsIo = {
      existsSync: (p) => files.has(p),
      mkdirSync: () => undefined,
      readFileSync: (p) => files.get(p) ?? "",
      writeFileSync: (p, data) => files.set(p, data),
    };

    for (const host of ["claude-code", "codex", "antigravity", "opencode", "pi"]) {
      const res = runCli(["init", "--host", host, "--presets", "safety,verification", "--dir", `/${host}`], "", { fsIo });
      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain(host);
    }

    expect(runCli(["init", "--host", "badhost", "--dir", "/x"], "", { fsIo }).exitCode).toBe(1);
    expect(runCli(["init", "--format", "toml", "--dir", "/x"], "", { fsIo }).exitCode).toBe(1);
    expect(runCli(["init", "--presets", "unknown", "--dir", "/x"], "", { fsIo }).exitCode).toBe(1);

    const refusal = runCli(["init", "--dir", "/claude-code"], "", { fsIo });
    expect(refusal.exitCode).toBe(1);
    expect(refusal.stdout).toContain("already exists");

    const forcedJson = runCli(["init", "--format", "json", "--dir", "/claude-code", "--force"], "", { fsIo });
    expect(forcedJson.exitCode).toBe(0);
    expect(JSON.parse(files.get(join("/claude-code", ".harriet.json"))!)).toMatchObject({ version: 1, mode: "enforce" });
  });

  it("eval dry-runs tool and prompt policy rules without modifying ledger", () => {
    const toolRes = runCli(["eval", "--tool", "Bash", "--cmd", "rm -rf /tmp", "--json"], "", deps);
    expect(toolRes.exitCode).toBe(0);
    expect(JSON.parse(toolRes.stdout)).toMatchObject({ kind: "tool", decision: "block" });

    const humanTool = runCli(["eval", "--tool", "Read", "--path", ".env"], "", { rulesText: "version: 1\nextends: [preset:safety]\n" });
    expect(humanTool.exitCode).toBe(0);
    expect(humanTool.stdout).toContain("BLOCK");

    const argJson = runCli(["eval", "--tool", "Bash", "--arg", '{"command":"echo ok"}'], "", deps);
    expect(argJson.exitCode).toBe(0);
    expect(argJson.stdout).toContain("PASS");

    expect(runCli(["eval", "--tool", "Bash", "--arg", "{"], "", deps).exitCode).toBe(1);
    expect(runCli(["eval"], "", deps).exitCode).toBe(1);

    const promptRes = runCli(
      ["eval", "--prompt", "fix it", "--json"],
      "",
      { rulesText: "version: 1\nextends: [preset:clarify]\n" },
    );
    expect(promptRes.exitCode).toBe(0);
    expect(JSON.parse(promptRes.stdout)).toMatchObject({ kind: "prompt", band: "REQUIRE" });

    const humanPrompt = runCli(["eval", "--prompt", "fix it"], "", { rulesText: "version: 1\nextends: [preset:clarify]\n" });
    expect(humanPrompt.exitCode).toBe(0);
    expect(humanPrompt.stdout).toContain("band=REQUIRE");

    const evalRewrite = runCli(
      ["eval", "--tool", "Bash", "--cmd", "npm test", "--failures", "3", "--permission-mode", "bypassPermissions"],
      "",
      { rulesText: "version: 1\nextends: [preset:verification]\n" },
    );
    expect(evalRewrite.exitCode).toBe(0);
    expect(evalRewrite.stdout).toContain("BLOCK");

    const passPrompt = runCli(["eval", "--prompt", "hello", "--cwd", "/nonexistent"], "", {
      rulesText: "version: 1\nextends: [preset:safety]\n",
      factsIo: { execSync: () => { throw new Error("no git"); }, existsSync: () => false, readFileSync: () => "" },
    });
    expect(passPrompt.exitCode).toBe(0);
    expect(passPrompt.stdout).toContain("no rules matched");

    const stopEval = runCli(["eval", "--event", "stop", "--prompt", "done"], "", { rulesText: "version: 1\nextends: [preset:safety]\n" });
    expect(stopEval.exitCode).toBe(0);

    // Session start + post_bash + post_edit via Codex shim with memory ledger
    const rowsWritten: string[] = [];
    const memLedger = {
      io: { existsSync: () => false, mkdirSync: () => undefined, appendFileSync: (_p: string, d: string) => rowsWritten.push(d), readFileSync: () => "" },
      path: "/mem-ledger.jsonl",
      now: "2026-11-21T00:00:00.000Z",
    };
    runCli(["on", "post_bash"], JSON.stringify({ session_id: "s", tool_name: "Bash", tool_input: { command: "npm test" }, success: true }), { ...deps, ledger: memLedger });
    runCli(["on", "post_edit"], JSON.stringify({ session_id: "s", tool_name: "Edit", success: true }), { ...deps, ledger: memLedger });
    expect(rowsWritten.length).toBeGreaterThanOrEqual(3);
    expect(JSON.parse(runCli(["on", "session_start"], JSON.stringify({ session_id: "s" }), { ...deps, ledger: memLedger }).stdout)).toEqual({});
    expect(JSON.parse(runCli(["on"], "{}", deps).stdout)).toEqual({});
    expect(JSON.parse(runCli(["on", "--host", "claude-code", "UserPromptSubmit"], JSON.stringify({ prompt: "hello", session_id: "s" }), deps).stdout)).toEqual({});
    expect(JSON.parse(runCli(["on", "--host", "antigravity", "UserPromptSubmit"], JSON.stringify({ prompt: "hello", conversationId: "s" }), deps).stdout)).toEqual({});
  });

  it("doctor reports configuration health and exits non-zero when invalid", () => {
    const ok = runCli(["doctor", "--json"], "", { rulesText: "version: 1\nextends: [preset:safety]\n" });
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ ok: true, mode: "enforce" });

    const humanOk = runCli(["doctor"], "", { rulesText: "version: 1\nextends: [preset:safety]\n" });
    expect(humanOk.exitCode).toBe(0);
    expect(humanOk.stdout).toContain("Harriet Doctor — OK");

    const bad = runCli(["doctor"], "", { policyLoader: () => ({ rules: [], errors: ["broken config"], sources: ["bad"] }) });
    expect(bad.exitCode).toBe(1);
    expect(bad.stdout).toContain("ISSUES FOUND");
  });

  it("lint validates declarative YAML, explicit files, and rejects non-commutative pairs", () => {
    const clean = runCli(["lint"], "", { rulesText: "- id: a\n  when: { band: ambiguous }\n  then: { action: inject_nudge, text: \"x\" }\n" });
    expect(clean.exitCode).toBe(0);
    expect(JSON.parse(clean.stdout)).toEqual({ ok: true, issues: [] });

    const missingFile = runCli(["lint", "/nonexistent/harriet.yaml"], "", deps);
    expect(missingFile.exitCode).toBe(1);
    expect(JSON.parse(missingFile.stdout).ok).toBe(false);

    const source = `- id: deny
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_deny, reason: "no" }
- id: dry
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "x" }
`;
    const res = runCli(["lint"], "", { rulesText: source });
    expect(res.exitCode).toBe(1);
    expect((JSON.parse(res.stdout) as { issues: string[] }).issues.some((i) => i.includes("non-commutative"))).toBe(true);
  });

  it("rules, log, status, stats, and --version inspect policy and ledger cleanly", () => {
    expect(runCli(["--version"], "", {}).stdout.trim()).toBe("0.1.0");

    const resRules = runCli(["rules", "--json"], "", {
      policyLoader: () => ({
        rules: [{ id: "project-check", when: { tool: "Bash", arg_match: "deploy" }, then: { action: "gate_deny", reason: "review" } }],
        errors: [],
        sources: ["built-in defaults", "/repo/.harriet.yaml"],
      }),
    });
    expect(resRules.exitCode).toBe(0);
    expect(JSON.parse(resRules.stdout)).toMatchObject({ sources: ["built-in defaults", "/repo/.harriet.yaml"] });

    const humanRules = runCli(["rules"], "", {
      policyLoader: () => ({
        rules: [{ id: "project-check", when: { tool: "Bash", arg_match: "deploy" }, then: { action: "gate_deny", reason: "review" } }],
        errors: [],
        sources: ["built-in defaults", "/repo/.harriet.yaml"],
      }),
    });
    expect(humanRules.stdout).toContain("project-check | when tool=\"Bash\" AND arg_match=\"deploy\" | then gate_deny");
    expect(runCli(["rules"], "", { policyLoader: () => ({ rules: [], errors: ["bad"], sources: [] }) }).exitCode).toBe(1);
    expect(runCli(["rules"], "", { policyLoader: () => { throw new Error("boom"); } }).exitCode).toBe(1);

    const row = (n: number, action: string) => ({
      ts: `2026-09-17T10:00:${String(n).padStart(2, "0")}.000Z`,
      host: "codex",
      session: n % 4 === 0 ? "s1" : "s2",
      event: action === "pass" ? "pre_tool" : "turn",
      band: "PASS",
      action,
      bytes_injected: action === "pass" ? 0 : 10,
      rule_id: action === "pass" ? undefined : `rule-${n}`,
    });
    const rows = Array.from({ length: 40 }, (_, i) => row(i, i % 2 ? "inject_nudge" : "pass"));

    const logRes = runCli(["log", "--limit", "5", "--session", "s2"], "", { ledgerRows: () => rows });
    expect(logRes.exitCode).toBe(0);
    expect(logRes.stdout.trim().split("\n")).toHaveLength(5);

    expect(runCli(["status"], "", { ledgerRows: () => [] }).stdout).toContain("No Harriet interventions");
    expect(JSON.parse(runCli(["log", "--json"], "", { ledgerRows: () => rows }).stdout)).toHaveLength(15);
    expect(runCli(["log"], "", { ledgerRows: () => { throw new Error("io err"); } }).exitCode).toBe(1);

    const statsJson = runCli(["stats", "--json"], "", { ledgerRows: () => rows });
    expect(statsJson.exitCode).toBe(0);
    expect(JSON.parse(statsJson.stdout)).toMatchObject({ total: 40, passes: 20, interventions: 20, bytesInjected: 200 });

    const statsText = runCli(["stats"], "", { ledgerRows: () => rows });
    expect(statsText.exitCode).toBe(0);
    expect(statsText.stdout).toContain("Today's ledger summary: 40 events");
    expect(runCli(["stats"], "", { ledgerRows: () => { throw new Error("io err"); } }).exitCode).toBe(1);
  });

  it("reads stdin only for the 'on' subcommand and handles stdin errors gracefully", () => {
    const spy = vi.fn(() => '{"hook_event_name":"PreToolUse"}');
    expect(readStdinForCommand(["doctor"], spy)).toBe("");
    expect(readStdinForCommand(["lint"], spy)).toBe("");
    expect(readStdinForCommand([], spy)).toBe("");
    expect(spy).not.toHaveBeenCalled();

    expect(readStdinForCommand(["on"], spy)).toBe('{"hook_event_name":"PreToolUse"}');
    expect(readStdinForCommand(["on", "--host", "codex"], spy)).toBe('{"hook_event_name":"PreToolUse"}');
    expect(spy).toHaveBeenCalledTimes(2);

    const throwingSpy = vi.fn(() => {
      throw new Error("EAGAIN");
    });
    expect(readStdinForCommand(["on"], throwingSpy)).toBe("");
    expect(throwingSpy).toHaveBeenCalledTimes(1);
  });

  it("runs the real CLI entry point cleanly against --help and disposable temp dir", () => {
    const cwd = resolve(fileURLToPath(new URL("../..", import.meta.url)));
    const helpProc = spawnSync(process.execPath, ["--import", "tsx", "src/cli/harriet.ts", "--help"], {
      cwd,
      encoding: "utf8",
      input: "",
    });
    expect(helpProc.status).toBe(0);
    expect(helpProc.stdout).toContain("Harriet");
    expect(helpProc.stderr).toBe("");

    const tmp = mkdtempSync(join(tmpdir(), "harriet-cli-"));
    try {
      const initProc = spawnSync(process.execPath, ["--import", "tsx", "src/cli/harriet.ts", "init", "--dir", tmp], {
        cwd,
        encoding: "utf8",
      });
      expect(initProc.status).toBe(0);
      expect(initProc.stdout).toContain("Created");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
