import { loadHarrietConfig } from "../config/rules.js";
import { DEFAULT_RULES_SOURCE } from "../core/defaults.js";
import { emittedFromHistory, type Action, type Rule } from "../core/policy.js";
import { runTool, runTurn } from "../core/orchestrator.js";
import type { FactInput, Locale } from "../core/triage.js";
import type { LedgerRecord } from "../core/ledger.js";
import { canonicalToolForRule, createHostRuntime, type HostRuntimeDeps } from "../runtime/host-runtime.js";

export interface PiEvent {
  text?: string;
  prompt?: string;
  tool?: string;
  toolName?: string;
  sessionID?: string;
  input?: Record<string, unknown>;
  isError?: boolean;
  error?: string;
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

export interface PiToolFacts {
  sameFailureCount?: number | null;
  editsSinceTest?: number | null;
  permission_mode?: string;
}

export interface PiDeps {
  rules?: Rule[];
  rulesSource?: string;
  cwd?: string | (() => string);
  now?: string;
  collect?: (info: { prompt: string; sessionID?: string }) => FactInput;
  toolFacts?: (info: { tool: string; args: Record<string, unknown>; sessionID?: string }) => PiToolFacts;
  sessionId?: (ctx?: PiCtx) => string;
  budgets?: { maxContinuations?: number; nudgeBytes?: number };
  locales?: readonly Locale[];
  clarifyDeicticTokens?: number;
  stopContinuations?: number;
  onToolResult?: (e: PiEvent) => void;
  coreSummary?: () => string;
  sink?: (row: LedgerRecord) => void;
  observeOnly?: boolean;
}

const coreDeps = (deps: PiDeps) => {
  if (deps.rules) {
    return {
      rules: deps.rules,
      observeOnly: deps.observeOnly,
      locales: deps.locales,
      clarifyDeicticTokens: deps.clarifyDeicticTokens,
    };
  }
  const globalSource = deps.rulesSource === DEFAULT_RULES_SOURCE ? undefined : deps.rulesSource;
  const cwd = typeof deps.cwd === "function" ? deps.cwd() : deps.cwd ?? process.cwd();
  const loaded = loadHarrietConfig({ cwd, globalSource });
  if (loaded.errors.length) throw new Error(`invalid rules: ${loaded.errors.join("; ")}`);
  return {
    rules: loaded.rules,
    observeOnly: deps.observeOnly ?? loaded.config.mode === "observe",
    locales: deps.locales ?? loaded.config.detection.locales,
    clarifyDeicticTokens: deps.clarifyDeicticTokens ?? loaded.config.limits.clarifyDeicticTokens,
    budgets: deps.budgets ?? {
      maxContinuations: loaded.config.limits.maxContinuations,
      nudgeBytes: loaded.config.limits.nudgeBudgetBytes,
    },
  };
};

const sessionFor = (deps: PiDeps, ctx?: PiCtx): string => deps.sessionId?.(ctx) ?? "";

function anchored(a: Action): string {
  return `[harriet:${a.ruleId}] ${a.text ?? a.textRef ?? a.obligation ?? a.reason ?? a.kind}`;
}

export function registerPiExtension(pi: PiApi, deps: PiDeps): void {
  const emittedSession = new Set<string>();

  pi.on("input", (e) => {
    const text = e.text ?? "";
    const session = e.sessionID ?? sessionFor(deps);
    const facts = deps.collect?.({ prompt: text, sessionID: session }) ?? {};
    const emitted = new Set([...emittedFromHistory(facts.sessionHistory ?? []), ...emittedSession]);
    const out = runTurn({ event: "prompt", prompt: text, host: "pi", session, turnId: 0, facts }, { ...coreDeps(deps), emitted });
    for (const a of out.actions) emittedSession.add(a.dedupeKey);
    for (const r of out.rows) deps.sink?.(r);
    if (out.actions.length === 0) return { action: "continue" };
    const nudge = out.actions.map(anchored).join("\n");
    return { action: "transform", text: `${text}\n\n${nudge}` };
  });

  pi.on("before_agent_start", (e) => {
    const prompt = e.prompt ?? "";
    const session = e.sessionID ?? sessionFor(deps);
    const facts = deps.collect?.({ prompt, sessionID: session }) ?? {};
    const emitted = new Set([...emittedFromHistory(facts.sessionHistory ?? []), ...emittedSession]);
    const out = runTurn({ event: "prompt", prompt, host: "pi", session, turnId: 0, facts }, { ...coreDeps(deps), emitted });
    for (const a of out.actions) emittedSession.add(a.dedupeKey);
    for (const r of out.rows) deps.sink?.(r);
    if (out.actions.length === 0) return undefined;
    return { message: { customType: "harriet", content: out.actions.map(anchored).join("\n"), display: true } };
  });

  pi.on("tool_call", (e) => {
    const tool = canonicalToolForRule(e.tool ?? e.toolName ?? "");
    const args = e.input ?? {};
    const session = e.sessionID ?? sessionFor(deps);
    const tf = deps.toolFacts?.({ tool, args, sessionID: session }) ?? {};
    const out = runTool(
      {
        tool,
        args,
        host: "pi",
        session,
        turnId: 0,
        sameFailureCount: tf.sameFailureCount,
        editsSinceTest: tf.editsSinceTest,
        permission_mode: tf.permission_mode,
      },
      coreDeps(deps),
    );
    for (const r of out.rows) deps.sink?.(r);
    const deny: Action | undefined = out.actions.find((a) => a.kind === "gate_deny");
    if (deny) return { block: true, reason: deny.reason ?? `[harriet:${deny.ruleId}]` };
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
    const emitted = new Set([...emittedFromHistory(facts.sessionHistory ?? []), ...emittedSession]);
    const out = runTurn(
      { event: "stop", prompt: "", host: "pi", session, turnId: 0, facts, stopContinuations: deps.stopContinuations ?? 0 },
      { ...coreDeps(deps), budgets: deps.budgets, emitted },
    );
    for (const a of out.actions) emittedSession.add(a.dedupeKey);
    for (const r of out.rows) deps.sink?.(r);
    const veto: Action | undefined = out.actions.find((a) => a.kind === "stop_veto");
    if (veto) pi.sendUserMessage(veto.reason ?? veto.obligation ?? `[harriet:${veto.ruleId}]`, { deliverAs: "followUp" });
  });

  pi.on("session_before_compact", () => ({ compaction: deps.coreSummary?.() }));
}

export interface PiRuntimeExtensionOptions extends HostRuntimeDeps {
  cwd?: string | (() => string);
  sessionId?: (ctx?: PiCtx) => string;
}

/**
 * Batteries-included Pi extension backed by the canonical `HostRuntime`
 * (automatic ledger persistence, fact caching, test verification, and loop breaking).
 */
export function createPiExtension(pi: PiApi, opts: PiRuntimeExtensionOptions = {}): void {
  const runtime = createHostRuntime(opts);
  const activeCwd = () => (typeof opts.cwd === "function" ? opts.cwd() : opts.cwd ?? process.cwd());
  const activeSession = (e?: PiEvent, ctx?: PiCtx) => e?.sessionID ?? opts.sessionId?.(ctx) ?? "default";

  pi.on("input", (e) => {
    const text = e.text ?? "";
    const out = runtime.handle({ type: "prompt", host: "pi", session: activeSession(e), cwd: activeCwd(), prompt: text });
    if (out.kind === "context" && out.text) return { action: "transform", text: `${text}\n\n${out.text}` };
    return { action: "continue" };
  });

  pi.on("before_agent_start", (e) => {
    const prompt = e.prompt ?? "";
    const out = runtime.handle({ type: "prompt", host: "pi", session: activeSession(e), cwd: activeCwd(), prompt });
    if (out.kind === "context" && out.text) {
      return { message: { customType: "harriet", content: out.text, display: true } };
    }
    return undefined;
  });

  pi.on("tool_call", (e) => {
    const tool = e.tool ?? e.toolName ?? "";
    const args = e.input ?? {};
    const out = runtime.handle({ type: "pre_tool", host: "pi", session: activeSession(e), cwd: activeCwd(), tool, args });
    if (out.kind === "block") return { block: true, reason: out.reason ?? "[harriet:gate_deny]" };
    if (out.kind === "rewrite" && out.updatedInput && e.input) Object.assign(e.input, out.updatedInput);
    return undefined;
  });

  pi.on("tool_result", (e) => {
    runtime.handle({
      type: "post_tool",
      host: "pi",
      session: activeSession(e),
      cwd: activeCwd(),
      tool: e.tool ?? e.toolName ?? "bash",
      args: e.input,
      ok: !e.isError,
      signature: e.isError ? (e.error ?? "tool failed") : undefined,
    });
  });

  pi.on("agent_settled", (e, ctx) => {
    if (ctx && typeof ctx.isIdle === "function" && !ctx.isIdle()) return;
    const out = runtime.handle({ type: "stop", host: "pi", session: activeSession(e, ctx), cwd: activeCwd() });
    if (out.kind === "block" && out.reason) {
      pi.sendUserMessage(out.reason, { deliverAs: "followUp" });
    } else if (out.kind === "context" && out.text) {
      pi.sendUserMessage(out.text, { deliverAs: "followUp" });
    }
  });

  pi.on("session_before_compact", (e) => {
    const out = runtime.handle({ type: "pre_compact", host: "pi", session: activeSession(e), cwd: activeCwd() });
    return { compaction: out.kind === "context" ? out.text : undefined };
  });
}
