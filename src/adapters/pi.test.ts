import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerPiExtension, type PiDeps, type PiApi } from "./pi.js";
import type { FactInput } from "../core/triage.js";

const RULES = `- id: clarify
  when: { band: REQUIRE, has_deictic: true }
  then: { action: inject_nudge, text: "ask ONE question" }
- id: ctx
  when: { band: NUDGE }
  then: { action: inject_context, text: "open: SPEC-005" }
- id: deny
  when: { tool: "Bash", arg_match: "rm\\s+-rf" }
  then: { action: gate_deny, reason: "nope" }
- id: dry
  when: { tool: "Bash", arg_match: "deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "deploy --dry" }
- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, reason: "update SPEC-005 + changelog" }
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
  registerPiExtension(api, { rulesSource: RULES, ...deps });
  return { handlers, sent, api };
}

describe("pi adapter — input", () => {
  it("transforms a REQUIRE prompt with an anchored nudge", () => {
    const { handlers } = harness();
    const r = handlers.input({ text: "sistemalo" });
    expect(r.action).toBe("transform");
    expect(r.text).toContain("[harness:clarify]");
  });
  it("passes a benign prompt through", () => {
    expect(harness().handlers.input({ text: "ciao" })).toEqual({ action: "continue" });
  });
  it("observe-only leaves a candidate prompt unchanged", () => {
    expect(harness({ observeOnly: true }).handlers.input({ text: "sistemalo" })).toEqual({ action: "continue" });
  });

  it("defaults a missing input string and forwards the host session ID to fact collection", () => {
    const collected: Array<{ prompt: string; sessionID?: string }> = [];
    const h = harness({ sessionId: () => "session-1", collect: (info) => { collected.push(info); return {}; } });
    expect(h.handlers.input({})).toEqual({ action: "continue" });
    expect(collected).toEqual([{ prompt: "", sessionID: "session-1" }]);
  });
});

describe("pi adapter — before_agent_start", () => {
  it("returns a persisted message for a NUDGE turn", () => {
    const { handlers } = harness({ collect: () => ({ artifactHasStructuredAnalysis: true, artifactMissingHtml: true }) });
    const r = handlers.before_agent_start({ prompt: "analyze rate limiting" });
    expect(r.message.customType).toBe("vh");
    expect(r.message.content).toContain("SPEC-005");
  });

  it("returns no message for a prompt that produces no policy action", () => {
    expect(harness().handlers.before_agent_start({ prompt: "ciao" })).toBeUndefined();
  });
});

describe("pi adapter — tool_call", () => {
  it("blocks a dangerous command", () => {
    const r = harness().handlers.tool_call({ tool: "Bash", input: { command: "rm -rf /" } });
    expect(r).toEqual({ block: true, reason: "nope" });
  });
  it("accepts Pi's native toolName field", () => {
    const r = harness().handlers.tool_call({ toolName: "Bash", input: { command: "rm -rf /" } });
    expect(r).toEqual({ block: true, reason: "nope" });
  });
  it("rewrites e.input in place", () => {
    const e = { tool: "Bash", input: { command: "deploy prod" } };
    expect(harness().handlers.tool_call(e)).toBeUndefined();
    expect(e.input.command).toBe("deploy --dry");
  });
  it("passes a harmless call", () => {
    expect(harness().handlers.tool_call({ tool: "Bash", input: { command: "ls" } })).toBeUndefined();
  });

  it("does not rewrite when the host omitted the mutable input object", () => {
    expect(harness().handlers.tool_call({ tool: "Bash" })).toBeUndefined();
  });

  it("loads project policy from the active working directory", () => {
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
});

describe("pi adapter — agent_settled (kickback)", () => {
  it("sends a follow-up when a stop_veto is owed and under the I-5 cap", () => {
    const h = harness({ collect: () => gateFacts });
    h.handlers.agent_settled({}, { isIdle: () => true });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.text).toContain("SPEC-005");
    expect(h.sent[0]!.opts).toEqual({ deliverAs: "followUp" });
  });
  it("respects the re-entry cap (no kickback when exhausted)", () => {
    const h = harness({ collect: () => gateFacts, stopContinuations: 1, budgets: { maxContinuations: 1 } });
    h.handlers.agent_settled({}, { isIdle: () => true });
    expect(h.sent).toHaveLength(0);
  });
  it("does not kick back when the model is still running", () => {
    const h = harness({ collect: () => gateFacts });
    h.handlers.agent_settled({}, { isIdle: () => false });
    expect(h.sent).toHaveLength(0);
  });

  it("evaluates settled obligations when the host omits its idle callback", () => {
    const h = harness({ collect: () => gateFacts });
    h.handlers.agent_settled({});
    expect(h.sent).toHaveLength(1);
  });
});

describe("pi adapter — session_before_compact", () => {
  it("returns a core-authored summary", () => {
    const { handlers } = harness({ coreSummary: () => "open obligations snapshot" });
    expect(handlers.session_before_compact({})).toEqual({ compaction: "open obligations snapshot" });
  });

  it("returns an empty compaction result when no summary provider is configured", () => {
    expect(harness().handlers.session_before_compact({})).toEqual({ compaction: undefined });
  });
});
