import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarriet, createOpenCodePlugin, type OCHarnessDeps } from "./opencode.js";
import type { CacheIo } from "../core/facts-cache.js";
import type { Io } from "../core/facts.js";
import type { LedgerIo, LedgerRecord } from "../core/ledger.js";

const RULES = `- id: clarify
  when: { band: REQUIRE, has_deictic: true }
  then: { action: inject_nudge, text: "ask ONE question before editing" }
- id: deny
  when: { tool: "Bash", arg_match: "rm\\s+-rf" }
  then: { action: gate_deny, reason: "no rm -rf" }
- id: force-dry
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "make deploy --dry-run" }
`;

const mkDeps = (over: Partial<OCHarnessDeps> = {}): OCHarnessDeps => ({
  cwd: "/__harriet_test_isolated__",
  rulesSource: RULES,
  ...over,
});
const userParts = (text: string) => ({ parts: [{ type: "text", text }, { type: "file", path: "x" }] });

describe("opencode adapter — chat.message", () => {
  it("appends an anchored [harriet:*] nudge part for a REQUIRE prompt without mutating user parts", () => {
    const out = userParts("fix it");
    const originals = out.parts.map((p) => ({ ...p }));
    createHarriet(mkDeps())["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts.slice(0, 2)).toEqual(originals);
    expect(out.parts).toHaveLength(3);
    expect((out.parts[2] as { text: string }).text).toContain("[harriet:clarify]");
    expect((out.parts[2] as { text: string }).text).toContain("ONE question");
  });

  it("prepends an owed obligation injected from getOwed()", () => {
    const out = userParts("hello");
    createHarriet(mkDeps({ getOwed: () => ["SPEC-015 update pending"] }))["chat.message"]({ sessionID: "s" }, out);
    const texts = out.parts.filter((p) => p.type === "text").map((p) => p.text);
    expect(texts.some((t) => t!.includes("[harriet:owed]") && t!.includes("SPEC-015"))).toBe(true);
  });

  it("benign prompt with no owed adds nothing", () => {
    const out = userParts("hello");
    createHarriet(mkDeps())["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts).toHaveLength(2);
  });

  it("handles missing prompt text and session identity cleanly", () => {
    const out = { parts: [] as Array<{ type: string; text?: string }> };
    createHarriet(mkDeps())["chat.message"]({}, out);
    expect(out.parts).toEqual([]);
  });

  it("observe-only records the candidate but does not append a nudge", () => {
    const out = userParts("fix it");
    createHarriet(mkDeps({ observeOnly: true }))["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts).toHaveLength(2);
  });

  it("writes ledger rows to the sink", () => {
    const written: LedgerRecord[] = [];
    createHarriet(mkDeps({ sink: (r) => written.push(r) }))["chat.message"]({ sessionID: "s" }, userParts("fix it"));
    expect(written.length).toBeGreaterThan(0);
    expect(written[0]!.host).toBe("opencode");
  });
});

describe("opencode adapter — tool.execute.before", () => {
  it("throws (denies) a dangerous command and never triggers prompt collect on tool gates", () => {
    let collectCalled = false;
    const h = createHarriet(mkDeps({
      collect: () => { collectCalled = true; return {}; },
      toolFacts: () => ({}),
    }));
    expect(() => h["tool.execute.before"]({ tool: "Bash", sessionID: "s" }, { args: { command: "rm -rf /" } })).toThrow(/rm -rf/);
    expect(collectCalled).toBe(false);
  });

  it("rewrites args via static patch", () => {
    const out = { args: { command: "make deploy" } };
    createHarriet(mkDeps())["tool.execute.before"]({ tool: "Bash", sessionID: "s" }, out);
    expect(out.args.command).toBe("make deploy --dry-run");
  });

  it("passes a harmless command unchanged", () => {
    const out = { args: { command: "make test" } };
    expect(() => createHarriet(mkDeps())["tool.execute.before"]({ tool: "Bash", sessionID: "s" }, out)).not.toThrow();
    expect(out.args).toEqual({ command: "make test" });
  });

  it("uses recorded failure and edit facts when evaluating a tool call", () => {
    const rules = `- id: repeated-failure
  when: { tool: "Bash", same_failure_gte: 3 }
  then: { action: gate_deny, reason: "change approach" }
- id: untested-edit
  when: { tool: "Edit", edits_since_test_gte: 2 }
  then: { action: gate_deny, reason: "run tests first" }
`;
    const hooks = createHarriet(mkDeps({
      rulesSource: rules,
      toolFacts: ({ tool }) => (tool === "Bash" ? { sameFailureCount: 3 } : { editsSinceTest: 2 }),
    }));
    expect(() => hooks["tool.execute.before"]({ tool: "Bash" }, { args: {} })).toThrow("change approach");
    expect(() => hooks["tool.execute.before"]({ tool: "Edit" }, { args: {} })).toThrow("run tests first");
  });

  it("loads project policy from the configured working directory", () => {
    const cwd = mkdtempSync(join(tmpdir(), "harriet-opencode-policy-"));
    try {
      writeFileSync(join(cwd, ".harriet.yaml"), `- id: project-deploy
  when: { tool: "Bash", arg_match: "deploy prod" }
  then: { action: gate_deny, reason: "project policy" }
`);
      const hooks = createHarriet(mkDeps({ cwd, rulesSource: RULES }));
      expect(() => hooks["tool.execute.before"](
        { tool: "Bash", sessionID: "s" },
        { args: { command: "deploy prod" } },
      )).toThrow("project policy");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("opencode adapter — compacting / permission.ask / HostRuntime plugin", () => {
  it("experimental.session.compacting pushes open obligations into context", () => {
    const output = { context: [] as string[], prompt: "keep me" };
    createHarriet(mkDeps({ openObligations: () => "SPEC-015 pending" }))["experimental.session.compacting"]({}, output);
    expect(output.context).toContain("SPEC-015 pending");
    expect(output.prompt).toBe("keep me");
  });

  it("permission.ask remains inert", () => {
    const output = { status: "ask" };
    createHarriet(mkDeps())["permission.ask"]({ permission: "edit" }, output);
    createHarriet(mkDeps({ permissionAskLive: true }))["permission.ask"]({}, output);
    expect(output.status).toBe("ask");
  });

  it("createOpenCodePlugin provides full HostRuntime loop-break and compaction support", () => {
    const files = new Map<string, string>([
      ["/repo/.harriet.yaml", "version: 1\nextends: [preset:safety, preset:verification]\n"],
    ]);
    const configIo = { existsSync: (p: string) => files.has(p), readFileSync: (p: string) => files.get(p) ?? "" };
    const ledgerIo: LedgerIo = {
      existsSync: (p) => files.has(p),
      mkdirSync: () => undefined,
      appendFileSync: (p, d) => files.set(p, (files.get(p) ?? "") + d),
      readFileSync: (p) => files.get(p) ?? "",
    };
    const cacheIo: CacheIo = {
      existsSync: (p) => files.has(p),
      mkdirSync: () => undefined,
      readFileSync: (p) => files.get(p) ?? "",
      writeFileSync: (p, d) => files.set(p, d),
      unlinkSync: (p) => { files.delete(p); },
    };
    const factsIo: Io = { execSync: () => "", existsSync: (p) => files.has(p), readFileSync: (p) => files.get(p) ?? "" };

    const plugin = createOpenCodePlugin({
      cwd: "/repo",
      homeDir: "/home/test",
      env: {},
      configIo,
      ledgerIo,
      ledgerPath: "/ledger.jsonl",
      factsIo,
      cacheIo,
      cacheRoot: "/cache",
    });

    for (let i = 0; i < 3; i++) {
      plugin["tool.execute.after"]({ tool: "Bash", sessionID: "s1" }, { args: { command: "npm test" }, isError: true, error: "fail" });
    }
    expect(() => plugin["tool.execute.before"]({ tool: "Bash", sessionID: "s1" }, { args: { command: "npm test" } })).toThrow(/3x identical failure/);

    const compactOut = { context: [] as string[] };
    plugin["experimental.session.compacting"]({ sessionID: "s1" }, compactOut);
    expect(compactOut.context[0]).toContain("unresolved");

    // Prompt nudge + tool rewrite + idle + permission.ask
    files.set("/repo/.harriet.yaml", `version: 1
extends: [preset:clarify]
rules:
  - id: rw
    when: { tool: Bash, arg_match: "^deploy$" }
    then: { action: gate_rewrite, rewrite_arg: command, rewrite_value: "deploy --dry" }
`);
    const chatOut = { parts: [{ type: "text", text: "fix it" }] };
    plugin["chat.message"]({ sessionID: "s2" }, chatOut);
    expect(chatOut.parts.some((p) => p.text?.includes("[harriet:clarify-deictic]"))).toBe(true);

    const rwOut = { args: { command: "deploy" } };
    plugin["tool.execute.before"]({ tool: "Bash", sessionID: "s2" }, rwOut);
    expect(rwOut.args.command).toBe("deploy --dry");
    plugin["permission.ask"]({}, { status: "ask" });
    plugin.event({ event: { type: "session.idle", properties: { sessionID: "s2" } } });
  });
});
