import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHarriet, type OCHarnessDeps } from "./opencode.js";
import type { LedgerRecord } from "../core/ledger.js";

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

const mkDeps = (over: Partial<OCHarnessDeps> = {}): OCHarnessDeps => ({ rulesSource: RULES, ...over });

const userParts = (text: string) => ({ parts: [{ type: "text", text }, { type: "file", path: "x" }] });

describe("opencode adapter — chat.message", () => {
  it("appends an anchored nudge part for a REQUIRE prompt (never mutates user parts)", () => {
    const out = userParts("sistemalo");
    const originals = out.parts.map((p) => ({ ...p }));
    createHarriet(mkDeps())["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts.slice(0, 2)).toEqual(originals);
    expect(out.parts).toHaveLength(3);
    expect((out.parts[2] as { text: string }).text).toContain("[harness:clarify]");
    expect((out.parts[2] as { text: string }).text).toContain("ONE question");
  });

  it("prepends an owed obligation injected from getOwed()", () => {
    const out = userParts("ciao");
    createHarriet(mkDeps({ getOwed: () => ["SPEC-005 update pending"] }))["chat.message"]({ sessionID: "s" }, out);
    const texts = out.parts.filter((p) => p.type === "text").map((p) => p.text);
    expect(texts.some((t) => t!.includes("[harness:owed]") && t!.includes("SPEC-005"))).toBe(true);
  });

  it("benign prompt with no owed adds nothing", () => {
    const out = userParts("ciao");
    createHarriet(mkDeps())["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts).toHaveLength(2);
  });

  it("handles missing prompt text and session identity as empty values", () => {
    const out = { parts: [] as Array<{ type: string; text?: string }> };
    createHarriet(mkDeps())["chat.message"]({}, out);
    expect(out.parts).toEqual([]);
  });

  it("observe-only records the candidate but does not append a nudge", () => {
    const out = userParts("sistemalo");
    createHarriet(mkDeps({ observeOnly: true }))["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts).toHaveLength(2);
  });

  it("writes ledger rows to the sink", () => {
    const written: LedgerRecord[] = [];
    createHarriet(mkDeps({ sink: (r) => written.push(r) }))["chat.message"]({ sessionID: "s" }, userParts("sistemalo"));
    expect(written.length).toBeGreaterThan(0);
    expect(written[0]!.host).toBe("opencode");
  });
});

describe("opencode adapter — tool.execute.before", () => {
  it("throws (denies) a dangerous command", () => {
    const h = createHarriet(mkDeps());
    expect(() => h["tool.execute.before"]({ tool: "Bash", sessionID: "s" }, { args: { command: "rm -rf /" } })).toThrow(/rm -rf/);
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
      toolFacts: ({ tool }) => tool === "Bash" ? { sameFailureCount: 3 } : { editsSinceTest: 2 },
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

describe("opencode adapter — compacting / permission.ask", () => {
  it("experimental.session.compacting pushes open obligations into context", () => {
    const output = { context: [] as string[], prompt: "" };
    createHarriet(mkDeps({ openObligations: () => "SPEC-005 pending" }))["experimental.session.compacting"]({}, output);
    expect(output.context).toContain("SPEC-005 pending");
  });

  it("permission.ask is inert while the hook is declared-but-dead (I-1.18.29)", () => {
    const output = { status: "ask" as string };
    createHarriet(mkDeps())["permission.ask"]({ permission: "edit" }, output);
    expect(output.status).toBe("ask");
  });

  it("keeps permission.ask inert even when the compatibility flag is set", () => {
    const output = { status: "ask" };
    createHarriet(mkDeps({ permissionAskLive: true }))["permission.ask"]({}, output);
    expect(output.status).toBe("ask");
  });

  it("calls the idle seam only for session.idle and tolerates absent session metadata", () => {
    const seen: string[] = [];
    const hooks = createHarriet(mkDeps({ onIdle: (session) => seen.push(session) }));
    hooks.event({ event: { type: "session.idle", properties: { sessionID: "s-1" } } });
    hooks.event({ event: { type: "session.idle" } });
    hooks.event({ event: { type: "session.updated", properties: { sessionID: "ignored" } } });
    expect(seen).toEqual(["s-1", ""]);
  });

  it("forwards tool result events to the optional result observer", () => {
    const seen: unknown[] = [];
    const hooks = createHarriet(mkDeps({ onToolResult: (...args) => seen.push(args) }));
    const input = { tool: "Bash", sessionID: "s-2" };
    const output = { args: { command: "make test" } };
    hooks["tool.execute.after"](input, output);
    expect(seen).toEqual([["Bash", output, "s-2"]]);
  });
});

describe("E4 — experimental API pins (G-4)", () => {
  it("compacting only mutates context, never the prompt", () => {
    const output = { context: [] as string[], prompt: "keep me" };
    createHarriet(mkDeps({ openObligations: () => "SPEC-005 pending" }))["experimental.session.compacting"]({}, output);
    expect(output.prompt).toBe("keep me");
    expect(output.context).toEqual(["SPEC-005 pending"]);
  });

  it("compacting pushes nothing when there are no obligations", () => {
    const output = { context: [] as string[], prompt: "" };
    createHarriet(mkDeps())["experimental.session.compacting"]({}, output);
    expect(output.context).toEqual([]);
  });

  it("chat.message is append-only and never mutates user parts (regression pin)", () => {
    const out = userParts("sistemalo");
    const snapshot = JSON.stringify(out.parts);
    createHarriet(mkDeps())["chat.message"]({ sessionID: "s" }, out);
    expect(out.parts.slice(0, 2)).toEqual(JSON.parse(snapshot));
    expect(out.parts.filter((p) => p.text?.startsWith("[harness:") === false)).toHaveLength(1);
    expect(out.parts[0]!.text).toBe("sistemalo");
  });
});
