import { runTurn, runTool } from "../core/orchestrator.js";
import { loadRuleConfig } from "../config/rules.js";
import { DEFAULT_RULES_SOURCE } from "../core/defaults.js";
import { emittedFromHistory, type Rule, type Action } from "../core/policy.js";
import type { FactInput } from "../core/triage.js";
import type { LedgerRecord } from "../core/ledger.js";

export interface OCPart { type: string; text?: string; }
export interface ChatInput { sessionID?: string; }
export interface ChatOutput { parts: OCPart[]; }
export interface ToolInput { tool: string; sessionID?: string; }
export interface ToolOutput { args: Record<string, unknown>; }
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
  if (deps.rules) return { rules: deps.rules, observeOnly: deps.observeOnly };
  const globalSource = deps.rulesSource === DEFAULT_RULES_SOURCE ? undefined : deps.rulesSource;
  const cwd = typeof deps.cwd === "function" ? deps.cwd() : deps.cwd ?? process.cwd();
  const config = loadRuleConfig({ cwd, globalSource });
  if (config.errors.length) throw new Error(`invalid rules: ${config.errors.join("; ")}`);
  return { rules: config.rules, observeOnly: deps.observeOnly };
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
        output.parts.push({ type: "text", text: `[harness:owed] ${owed}` });
      }
      const facts = deps.collect?.({ prompt: text, sessionID: input.sessionID }) ?? {};
      const emitted = emittedFromHistory(facts.sessionHistory ?? []);
      const out = runTurn({ prompt: text, host: "opencode", session, turnId: 0, facts }, { ...ruleCoreDeps(deps), emitted });
      sink(out.rows);
      for (const a of out.actions) {
        const body = a.text ?? (a.textRef ? `see ${a.textRef}` : `[${a.kind}]`);
        output.parts.push({ type: "text", text: `[harness:${a.ruleId}] ${body}` });
      }
    },

    "tool.execute.before": (input, output) => {
      const tf = deps.toolFacts?.({ tool: input.tool, args: output.args, sessionID: input.sessionID }) ?? {};
      const emitted = deps.toolFacts ? emittedFromHistory((deps.collect?.({ prompt: "", sessionID: input.sessionID }) ?? {}).sessionHistory ?? []) : undefined;
      const out = runTool(
        { tool: input.tool, args: output.args, host: "opencode", session: input.sessionID ?? "", turnId: 0, sameFailureCount: tf.sameFailureCount, editsSinceTest: tf.editsSinceTest, permission_mode: tf.permission_mode },
        { ...ruleCoreDeps(deps), emitted }
      );
      sink(out.rows);
      const deny: Action | undefined = out.actions.find((a) => a.kind === "gate_deny");
      if (deny) throw new Error(deny.reason ?? `[harness:${deny.ruleId}]`);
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
      // Declared-but-dead on opencode 1.18.29 (§2 evidence). Inert until
      // permissionAskLive (upstream #7006 / PR #19453); never mutates output.
      if (!deps.permissionAskLive) return;
    },

    event: (arg) => {
      if (arg.event.type === "session.idle") deps.onIdle?.(arg.event.properties?.sessionID ?? "");
    },
  };
}
