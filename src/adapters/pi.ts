import { runTurn, runTool } from "../core/orchestrator.js";
import { loadRuleConfig } from "../config/rules.js";
import { DEFAULT_RULES_SOURCE } from "../core/defaults.js";
import type { Rule, Action } from "../core/policy.js";
import type { FactInput } from "../core/triage.js";
import type { LedgerRecord } from "../core/ledger.js";

export interface PiEvent {
  text?: string;
  prompt?: string;
  tool?: string;
  toolName?: string;
  sessionID?: string;
  input?: Record<string, unknown>;
  isError?: boolean;
}
export interface PiCtx {
  isIdle?: () => boolean;
  sessionManager?: unknown;
  mode?: string;
  hasUI?: boolean;
}
export interface PiApi {
  on: (event: string, handler: (e: PiEvent, ctx?: PiCtx) => unknown) => void;
  sendUserMessage: (text: string, opts?: { deliverAs?: string }) => void;
}

export interface PiDeps {
  rules?: Rule[];
  rulesSource?: string;
  cwd?: string | (() => string);
  now?: string;
  collect?: (info: { prompt: string; sessionID?: string }) => FactInput;
  sessionId?: (ctx?: PiCtx) => string;
  budgets?: { maxContinuations?: number };
  stopContinuations?: number;
  onToolResult?: (e: PiEvent) => void;
  coreSummary?: () => string;
  sink?: (row: LedgerRecord) => void;
  observeOnly?: boolean;
}

const coreDeps = (deps: PiDeps) => {
  if (deps.rules) return { rules: deps.rules, observeOnly: deps.observeOnly };
  const globalSource = deps.rulesSource === DEFAULT_RULES_SOURCE ? undefined : deps.rulesSource;
  const cwd = typeof deps.cwd === "function" ? deps.cwd() : deps.cwd ?? process.cwd();
  const config = loadRuleConfig({ cwd, globalSource });
  if (config.errors.length) throw new Error(`invalid rules: ${config.errors.join("; ")}`);
  return { rules: config.rules, observeOnly: deps.observeOnly };
};
const sessionFor = (deps: PiDeps, ctx?: PiCtx): string => deps.sessionId?.(ctx) ?? "";

function anchored(a: Action): string {
  return `[harness:${a.ruleId}] ${a.text ?? a.textRef ?? a.obligation ?? a.reason ?? a.kind}`;
}

export function registerPiExtension(pi: PiApi, deps: PiDeps): void {
  pi.on("input", (e) => {
    const text = e.text ?? "";
    const session = sessionFor(deps);
    const facts = deps.collect?.({ prompt: text, sessionID: session }) ?? {};
    const out = runTurn({ prompt: text, host: "pi", session, turnId: 0, facts }, coreDeps(deps));
    for (const r of out.rows) deps.sink?.(r);
    if (out.actions.length === 0) return { action: "continue" };
    const nudge = out.actions.map(anchored).join("\n");
    return { action: "transform", text: `${text}\n\n${nudge}` };
  });

  pi.on("before_agent_start", (e) => {
    const prompt = e.prompt ?? "";
    const session = sessionFor(deps);
    const facts = deps.collect?.({ prompt, sessionID: session }) ?? {};
    const out = runTurn({ prompt, host: "pi", session, turnId: 0, facts }, coreDeps(deps));
    for (const r of out.rows) deps.sink?.(r);
    if (out.actions.length === 0) return undefined;
    return { message: { customType: "vh", content: out.actions.map(anchored).join("\n"), display: true } };
  });

  pi.on("tool_call", (e) => {
    const tool = e.tool ?? e.toolName ?? "";
    const args = e.input ?? {};
    const session = sessionFor(deps);
    const out = runTool({ tool, args, host: "pi", session, turnId: 0 }, coreDeps(deps));
    for (const r of out.rows) deps.sink?.(r);
    const deny: Action | undefined = out.actions.find((a) => a.kind === "gate_deny");
    if (deny) return { block: true, reason: deny.reason ?? `[harness:${deny.ruleId}]` };
    const rw = out.actions.find((a) => a.kind === "gate_rewrite" && a.rewrite);
    if (rw?.rewrite && e.input) Object.assign(e.input, { [rw.rewrite.key]: rw.rewrite.value });
    return undefined;
  });

  pi.on("tool_result", (e) => {
    deps.onToolResult?.(e);
  });

  pi.on("agent_settled", (_e, ctx) => {
    if (ctx && typeof ctx.isIdle === "function" && !ctx.isIdle()) return;
    const session = sessionFor(deps, ctx);
    const facts = deps.collect?.({ prompt: "", sessionID: session }) ?? {};
    const out = runTurn(
      { prompt: "", host: "pi", session, turnId: 0, facts, stopContinuations: deps.stopContinuations ?? 0 },
      { ...coreDeps(deps), budgets: deps.budgets }
    );
    for (const r of out.rows) deps.sink?.(r);
    const veto: Action | undefined = out.actions.find((a) => a.kind === "stop_veto");
    if (veto) pi.sendUserMessage(veto.reason ?? veto.obligation ?? `[harness:${veto.ruleId}]`, { deliverAs: "followUp" });
  });

  pi.on("session_before_compact", () => ({ compaction: deps.coreSummary?.() }));
}
