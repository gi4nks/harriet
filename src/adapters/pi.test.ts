import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPiExtension, registerPiExtension, type PiDeps, type PiApi } from "./pi.js";
import type { CacheIo } from "../core/facts-cache.js";
import type { Io } from "../core/facts.js";
import type { LedgerIo } from "../core/ledger.js";
import type { FactInput } from "../core/triage.js";

const RULES = `- id: clarify
  when: { band: REQUIRE, has_deictic: true }
  then: { action: inject_nudge, text: "ask ONE question" }
- id: ctx
  when: { band: NUDGE }
  then: { action: inject_context, text: "open: SPEC-015" }
- id: deny
  when: { tool: "Bash", arg_match: "rm\\s+-rf" }
  then: { action: gate_deny, reason: "nope" }
- id: dry
  when: { tool: "Bash", arg_match: "deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "deploy --dry" }
- id: spec-sync
  when: { event: stop, touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, reason: "update SPEC-015" }
`;

const gateFacts: FactInput = {
  touchedPaths: ["src/x.ts"],
  substantive: true,
  specTouched: false,
  specUntouched: true,
  srcChangedWithoutSpec: true,
};

type EvFn = (e: any, ctx?: any) => any;
type Handlers = Record<
  "input" | "before_agent_start" | "tool_call" | "tool_result" | "agent_settled" | "session_before_compact",
  EvFn
>;
interface Captured {
  handlers: Handlers;
  sent: Array<{ text: string; opts?: unknown }>;
}

function harness(deps: Partial<PiDeps> = {}): Captured & { api: PiApi } {
  const handlers = {} as Handlers;
  const sent: Captured["sent"] = [];
  const api: PiApi = {
    on: (event, fn) => {
      handlers[event as keyof Handlers] = fn as EvFn;
    },
    sendUserMessage: (text, opts) => {
      sent.push({ text, opts });
    },
  };
  registerPiExtension(api, { cwd: "/__harriet_test_isolated__", rulesSource: RULES, ...deps });
  return { handlers, sent, api };
}

describe("pi adapter — input & before_agent_start", () => {
  it("transforms a REQUIRE prompt with [harriet:<id>] and deduplicates before_agent_start in same session (F-08)", () => {
    const { handlers } = harness({ sessionId: () => "s1" });
    const first = handlers.input({ text: "fix it" });
    expect(first.action).toBe("transform");
    expect(first.text).toContain("[harriet:clarify]");

    // Same prompt rule already emitted in this session -> before_agent_start should not duplicate it
    const second = handlers.before_agent_start({ prompt: "fix it" });
    expect(second).toBeUndefined();
  });

  it("uses customType 'harriet' on before_agent_start (F-03)", () => {
    const { handlers } = harness({ collect: () => ({ artifactHasStructuredAnalysis: true, artifactMissingHtml: true }) });
    const r = handlers.before_agent_start({ prompt: "analyze rate limiting" });
    expect(r.message.customType).toBe("harriet");
    expect(r.message.content).toContain("[harriet:ctx]");
  });

  it("passes a benign prompt through and honors observeOnly", () => {
    expect(harness().handlers.input({ text: "hello" })).toEqual({ action: "continue" });
    expect(harness({ observeOnly: true }).handlers.input({ text: "fix it" })).toEqual({ action: "continue" });
  });
});

describe("pi adapter — tool_call & agent_settled", () => {
  it("blocks dangerous commands, forwards toolFacts for loop-break, and rewrites e.input", () => {
    const loopRules = `- id: loop-break
  allow_bypass_permissions: false
  when: { tool: "Bash", same_failure_gte: 3 }
  then: { action: gate_deny, reason: "loop broken" }
`;
    const hLoop = harness({ rulesSource: loopRules, toolFacts: () => ({ sameFailureCount: 3 }) });
    expect(hLoop.handlers.tool_call({ tool: "Bash", input: { command: "npm test" } })).toEqual({
      block: true,
      reason: "loop broken",
    });

    expect(harness().handlers.tool_call({ toolName: "Bash", input: { command: "rm -rf /" } })).toEqual({ block: true, reason: "nope" });

    const e = { tool: "Bash", input: { command: "deploy prod" } };
    expect(harness().handlers.tool_call(e)).toBeUndefined();
    expect(e.input.command).toBe("deploy --dry");
  });

  it("loads project policy from cwd", () => {
    const cwd = mkdtempSync(join(tmpdir(), "harriet-pi-policy-"));
    try {
      writeFileSync(join(cwd, ".harriet.yaml"), `- id: project-deploy
  when: { tool: "Bash", arg_match: "deploy prod" }
  then: { action: gate_deny, reason: "project policy" }
`);
      const h = harness({ cwd, rulesSource: RULES });
      expect(h.handlers.tool_call({ tool: "Bash", input: { command: "deploy prod" } })).toEqual({
        block: true,
        reason: "project policy",
      });
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("agent_settled sends stop_veto follow-up only when idle and within cap", () => {
    const h = harness({ collect: () => gateFacts });
    h.handlers.agent_settled({}, { isIdle: () => true });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.text).toContain("SPEC-015");
    expect(h.sent[0]!.opts).toEqual({ deliverAs: "followUp" });

    const capped = harness({ collect: () => gateFacts, stopContinuations: 1, budgets: { maxContinuations: 1 } });
    capped.handlers.agent_settled({}, { isIdle: () => true });
    expect(capped.sent).toHaveLength(0);
  });
});

describe("pi adapter — createPiExtension (HostRuntime backed)", () => {
  it("records tool failures and blocks on the 3rd identical failure", () => {
    const files = new Map<string, string>([
      ["/repo/.harriet.yaml", "version: 1\nextends: [preset:safety, preset:verification]\n"],
    ]);
    const handlers = {} as Handlers;
    const api: PiApi = {
      on: (ev, fn) => { handlers[ev as keyof Handlers] = fn as EvFn; },
      sendUserMessage: () => undefined,
    };
    createPiExtension(api, {
      cwd: "/repo",
      homeDir: "/home/test",
      env: {},
      configIo: { existsSync: (p) => files.has(p), readFileSync: (p) => files.get(p) ?? "" },
      ledgerIo: {
        existsSync: (p) => files.has(p),
        mkdirSync: () => undefined,
        appendFileSync: (p, d) => files.set(p, (files.get(p) ?? "") + d),
        readFileSync: (p) => files.get(p) ?? "",
      } as LedgerIo,
      ledgerPath: "/ledger.jsonl",
      factsIo: { execSync: () => "", existsSync: (p) => files.has(p), readFileSync: (p) => files.get(p) ?? "" } as Io,
      cacheIo: {
        existsSync: (p) => files.has(p),
        mkdirSync: () => undefined,
        readFileSync: (p) => files.get(p) ?? "",
        writeFileSync: (p, d) => files.set(p, d),
        unlinkSync: (p) => { files.delete(p); },
      } as CacheIo,
      cacheRoot: "/cache",
    });

    for (let i = 0; i < 3; i++) {
      handlers.tool_result({ sessionID: "s1", tool: "Bash", input: { command: "npm test" }, isError: true, error: "boom" });
    }
    const denied = handlers.tool_call({ sessionID: "s1", tool: "Bash", input: { command: "npm test" } });
    expect(denied).toMatchObject({ block: true, reason: expect.stringContaining("3x identical failure") });

    // Input, before_agent_start, agent_settled, compaction, and clean command
    expect(handlers.input({ sessionID: "s1", text: "hello" })).toEqual({ action: "continue" });
    expect(handlers.before_agent_start({ sessionID: "s1", prompt: "hello" })).toBeUndefined();
    expect(handlers.tool_call({ sessionID: "s-clean", tool: "Bash", input: { command: "echo ok" } })).toBeUndefined();

    // Pending edit without test triggers agent_settled follow-up when idle
    handlers.tool_result({ sessionID: "s2", tool: "Edit", input: { path: "src/a.ts" }, isError: false });
    handlers.agent_settled({ sessionID: "s2" }, { isIdle: () => false }); // skipped when busy
    handlers.agent_settled({ sessionID: "s2" }, { isIdle: () => true });
    expect(handlers.session_before_compact({ sessionID: "s1" })).toMatchObject({
      compaction: expect.stringContaining("unresolved"),
    });
    expect(handlers.session_before_compact({ sessionID: "clean" })).toEqual({ compaction: undefined });
  });

  it("supports custom prompt nudges and rewrites in createPiExtension", () => {
    const files = new Map<string, string>([
      ["/repo/.harriet.yaml", `version: 1
extends: [preset:clarify]
rules:
  - id: rw
    when: { tool: Bash, arg_match: "^deploy$" }
    then: { action: gate_rewrite, rewrite_arg: command, rewrite_value: "deploy --dry" }
`],
    ]);
    const handlers = {} as Handlers;
    const sent: Array<{ text: string; opts?: unknown }> = [];
    const api: PiApi = {
      on: (ev, fn) => { handlers[ev as keyof Handlers] = fn as EvFn; },
      sendUserMessage: (text, opts) => { sent.push({ text, opts }); },
    };
    createPiExtension(api, {
      cwd: () => "/repo",
      sessionId: () => "s-custom",
      homeDir: "/home/test",
      env: {},
      configIo: { existsSync: (p) => files.has(p), readFileSync: (p) => files.get(p) ?? "" },
      ledgerIo: { existsSync: (p) => files.has(p), mkdirSync: () => undefined, appendFileSync: (p, d) => files.set(p, (files.get(p) ?? "") + d), readFileSync: (p) => files.get(p) ?? "" } as LedgerIo,
      ledgerPath: "/ledger.jsonl",
      factsIo: { execSync: () => "", existsSync: (p) => files.has(p), readFileSync: (p) => files.get(p) ?? "" } as Io,
      cacheIo: { existsSync: (p) => files.has(p), mkdirSync: () => undefined, readFileSync: (p) => files.get(p) ?? "", writeFileSync: (p, d) => files.set(p, d), unlinkSync: (p) => { files.delete(p); } } as CacheIo,
      cacheRoot: "/cache",
    });

    const transformed = handlers.input({ text: "fix it" });
    expect(transformed.action).toBe("transform");
    const rwInput = { command: "deploy" };
    handlers.tool_call({ tool: "Bash", input: rwInput });
    expect(rwInput.command).toBe("deploy --dry");
    expect(sent).toEqual([]);
  });
});
