import { loadHarrietConfig } from "../config/rules.js";
import { DEFAULT_RULES_SOURCE } from "../core/defaults.js";
import { emittedFromHistory, type Action, type Rule } from "../core/policy.js";
import { runTool, runTurn } from "../core/orchestrator.js";
import type { FactInput, Locale } from "../core/triage.js";
import type { LedgerRecord } from "../core/ledger.js";
import { canonicalToolForRule, createHostRuntime, type HostRuntimeDeps } from "../runtime/host-runtime.js";

export interface OCPart { type: string; text?: string; }
export interface ChatInput { sessionID?: string; }
export interface ChatOutput { parts: OCPart[]; }
export interface ToolInput { tool: string; sessionID?: string; }
export interface ToolOutput { args: Record<string, unknown>; isError?: boolean; error?: string; }
export interface CompactingOutput { context: string[]; prompt?: string; }
export interface PermissionInput { permission?: string; }
export interface PermissionOutput { status: string; }
export interface OCEvent { event: { type: string; properties?: { sessionID?: string } } }

export interface OCHarnessDeps {
  rules?: Rule[];
  rulesSource?: string;
  cwd?: string | (() => string);
  now?: string;
  collect?: (info: { prompt: string; sessionID?: string }) => FactInput;
  toolFacts?: (info: { tool: string; args: Record<string, unknown>; sessionID?: string }) => {
    sameFailureCount?: number | null;
    editsSinceTest?: number | null;
    permission_mode?: string;
  };
  getOwed?: (sessionID?: string) => string[];
  openObligations?: (sessionID?: string) => string;
  onToolResult?: (tool: string, output: ToolOutput, sessionID?: string) => void;
  onIdle?: (sessionID: string) => void;
  sink?: (row: LedgerRecord) => void;
  locales?: readonly Locale[];
  clarifyDeicticTokens?: number;
  permissionAskLive?: boolean;
  observeOnly?: boolean;
}

export interface HarrietHooks {
  "chat.message": (input: ChatInput, output: ChatOutput) => void;
  "tool.execute.before": (input: ToolInput, output: ToolOutput) => void;
  "tool.execute.after": (input: ToolInput, output: ToolOutput) => void;
  "experimental.session.compacting": (input: unknown, output: CompactingOutput) => void;
  "permission.ask": (input: PermissionInput, output: PermissionOutput) => void;
  event: (arg: OCEvent) => void;
}

const ruleCoreDeps = (deps: OCHarnessDeps) => {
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
    budgets: {
      maxContinuations: loaded.config.limits.maxContinuations,
      nudgeBytes: loaded.config.limits.nudgeBudgetBytes,
    },
  };
};

export function createHarriet(deps: OCHarnessDeps): HarrietHooks {
  const sink = (rows: LedgerRecord[]) => {
    for (const r of rows) deps.sink?.(r);
  };

  return {
    "chat.message": (input, output) => {
      const text = output.parts.find((p) => p.type === "text")?.text ?? "";
      const session = input.sessionID ?? "";
      for (const owed of deps.getOwed?.(session) ?? []) {
        output.parts.push({ type: "text", text: `[harriet:owed] ${owed}` });
      }
      const facts = deps.collect?.({ prompt: text, sessionID: input.sessionID }) ?? {};
      const emitted = emittedFromHistory(facts.sessionHistory ?? []);
      const out = runTurn({ prompt: text, host: "opencode", session, turnId: 0, facts }, { ...ruleCoreDeps(deps), emitted });
      sink(out.rows);
      for (const a of out.actions) {
        const body = a.text ?? (a.textRef ? `see ${a.textRef}` : `[${a.kind}]`);
        output.parts.push({ type: "text", text: `[harriet:${a.ruleId}] ${body}` });
      }
    },

    "tool.execute.before": (input, output) => {
      const tool = canonicalToolForRule(input.tool);
      const tf = deps.toolFacts?.({ tool, args: output.args, sessionID: input.sessionID }) ?? {};
      const out = runTool(
        {
          tool,
          args: output.args,
          host: "opencode",
          session: input.sessionID ?? "",
          turnId: 0,
          sameFailureCount: tf.sameFailureCount,
          editsSinceTest: tf.editsSinceTest,
          permission_mode: tf.permission_mode,
        },
        ruleCoreDeps(deps),
      );
      sink(out.rows);
      const deny: Action | undefined = out.actions.find((a) => a.kind === "gate_deny");
      if (deny) throw new Error(deny.reason ?? `[harriet:${deny.ruleId}]`);
      const rw = out.actions.find((a) => a.kind === "gate_rewrite" && a.rewrite);
      if (rw?.rewrite) Object.assign(output.args, { [rw.rewrite.key]: rw.rewrite.value });
    },

    "tool.execute.after": (input, output) => {
      deps.onToolResult?.(input.tool, output, input.sessionID);
    },

    "experimental.session.compacting": (_input, output) => {
      const obligations = deps.openObligations?.((_input as { sessionID?: string }).sessionID);
      if (obligations) output.context.push(obligations);
    },

    "permission.ask": (_input, _output) => {
      // Inert until upstream host permission hooks become live.
      if (!deps.permissionAskLive) return;
    },

    event: (arg) => {
      if (arg.event.type === "session.idle") deps.onIdle?.(arg.event.properties?.sessionID ?? "");
    },
  };
}

export interface OpenCodePluginOptions extends HostRuntimeDeps {
  cwd?: string | (() => string);
}

/**
 * Batteries-included OpenCode plugin factory backed by the canonical `HostRuntime`.
 */
export function createOpenCodePlugin(opts: OpenCodePluginOptions = {}): HarrietHooks {
  const runtime = createHostRuntime(opts);
  const activeCwd = () => (typeof opts.cwd === "function" ? opts.cwd() : opts.cwd ?? process.cwd());

  return {
    "chat.message": (input, output) => {
      const text = output.parts.find((p) => p.type === "text")?.text ?? "";
      const out = runtime.handle({
        type: "prompt",
        host: "opencode",
        session: input.sessionID ?? "default",
        cwd: activeCwd(),
        prompt: text,
      });
      if (out.kind === "context" && out.text) {
        output.parts.push({ type: "text", text: out.text });
      }
    },

    "tool.execute.before": (input, output) => {
      const out = runtime.handle({
        type: "pre_tool",
        host: "opencode",
        session: input.sessionID ?? "default",
        cwd: activeCwd(),
        tool: input.tool,
        args: output.args,
      });
      if (out.kind === "block") throw new Error(out.reason ?? "[harriet:gate_deny]");
      if (out.kind === "rewrite" && out.updatedInput) Object.assign(output.args, out.updatedInput);
    },

    "tool.execute.after": (input, output) => {
      runtime.handle({
        type: "post_tool",
        host: "opencode",
        session: input.sessionID ?? "default",
        cwd: activeCwd(),
        tool: input.tool,
        args: output.args,
        ok: !output.isError,
        signature: output.isError ? (output.error ?? "tool failed") : undefined,
      });
    },

    "experimental.session.compacting": (input, output) => {
      const session = (input as { sessionID?: string } | undefined)?.sessionID ?? "default";
      const out = runtime.handle({ type: "pre_compact", host: "opencode", session, cwd: activeCwd() });
      if (out.kind === "context" && out.text) output.context.push(out.text);
    },

    "permission.ask": () => undefined,

    event: (arg) => {
      if (arg.event.type === "session.idle") {
        runtime.handle({
          type: "stop",
          host: "opencode",
          session: arg.event.properties?.sessionID ?? "default",
          cwd: activeCwd(),
        });
      }
    },
  };
}
