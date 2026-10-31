import { runTurn, runTool } from "../core/orchestrator.js";
import { ENFORCEMENT, emittedFromHistory, type Action, type Rule, type Strength } from "../core/policy.js";
import { appendRow, defaultLedgerIo, recordToolResult, type LedgerIo } from "../core/ledger.js";
import type { FactInput } from "../core/triage.js";

export type CodexEvent =
  | "prompt"
  | "stop"
  | "pre_bash"
  | "pre_edit"
  | "post_edit"
  | "post_bash"
  | "session_start"
  | "post_compact"
  | "interrupt";

export interface CodexPayload {
  prompt?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  stop_hook_active?: boolean;
  source?: string;
  last_assistant_message?: string;
  permission_mode?: string;
  turn_id?: number | string;
  success?: boolean;
  is_error?: boolean;
  error?: string;
  tool_output?: string;
}

export interface AdapterDeps {
  rules?: Rule[];
  rulesSource?: string;
  now?: string;
  collect?: (payload: CodexPayload, event?: CodexEvent) => FactInput;
  stopContinuations?: number;
  budgets?: { maxContinuations?: number };
  openState?: (session: string) => string | undefined;
  ledger?: { io?: LedgerIo; path: string; now?: string };
  observeOnly?: boolean;
}

export type CodexStdout =
  | { kind: "pass" }
  | { kind: "context"; text: string }
  | { kind: "block"; reason: string }
  | { kind: "rewrite"; input: Record<string, unknown> };

const STRENGTH_RANK: Record<Strength, number> = { block: 0, "anchor-nudge": 1, pass: 2 };

function coreDeps(deps: AdapterDeps) {
  return {
    rules: deps.rules,
    rulesSource: deps.rulesSource,
    ledger: deps.ledger ? { io: deps.ledger.io ?? defaultLedgerIo, path: deps.ledger.path, now: deps.ledger.now ?? new Date().toISOString() } : undefined,
    budgets: deps.budgets,
    observeOnly: deps.observeOnly,
  };
}

function turnId(payload: CodexPayload): number | string {
  return payload.turn_id ?? 0;
}

function normalizedToolName(name: string): string {
  return name.toLowerCase().replace(/^(apply_patch|write|edit)$/, "edit");
}

function isTestCommand(command: unknown): command is string {
  if (typeof command !== "string") return false;
  return /(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?=$|[\s;&|:]|\/)/i.test(command)
    || /(?:^|[\s;&|])npx\s+(?:vitest|jest|playwright)(?:\s|$)/i.test(command)
    || /(?:^|[\s;&|])(?:pytest|nosetests)(?:\s|$)/i.test(command)
    || /(?:^|[\s;&|])(?:go\s+test|cargo\s+test)(?:\s|$)/i.test(command)
    || /(?:^|[\s;&|])make\s+(?:-C\s+\S+\s+)?(?:[\w.-]+[-_])?test(?:[-_:][\w.-]+)?(?=$|[\s;&|])/i.test(command);
}

function actionToStdout(a: Action, host: "codex"): CodexStdout | null {
  const strength = ENFORCEMENT[a.kind][host];
  if (strength === "block") {
    if (a.kind === "gate_rewrite") return { kind: "rewrite", input: {} };
    return { kind: "block", reason: a.reason ?? `[harness:${a.ruleId}]` };
  }
  if (strength === "anchor-nudge") {
    const body = a.text ?? (a.textRef ? `see ${a.textRef}` : "");
    return { kind: "context", text: `[harness:${a.ruleId}]${body ? " " + body : ""}` };
  }
  return null;
}

function bestStdout(actions: Action[]): CodexStdout {
  let best: { out: CodexStdout; rank: number } | null = null;
  for (const a of actions) {
    const out = actionToStdout(a, "codex");
    if (!out) continue;
    const rank = STRENGTH_RANK[ENFORCEMENT[a.kind].codex];
    if (!best || rank < best.rank) best = { out, rank };
    if (rank === 0) break;
  }
  return best?.out ?? { kind: "pass" };
}

export function handleCodexEvent(event: CodexEvent, payload: CodexPayload, deps: AdapterDeps): CodexStdout {
  const session = payload.session_id ?? "";

  if (event === "prompt") {
    const facts = deps.collect?.(payload, event) ?? {};
    const emitted = emittedFromHistory(facts.sessionHistory ?? []);
    const out = runTurn(
      { prompt: payload.prompt ?? "", host: "codex", session, turnId: turnId(payload), facts },
      { ...coreDeps(deps), emitted }
    );
    return bestStdout(out.actions);
  }

  if (event === "stop") {
    const facts = deps.collect?.(payload, event) ?? {};
    const emitted = emittedFromHistory(facts.sessionHistory ?? []);
    const stopContinuations = deps.stopContinuations ?? (payload.stop_hook_active ? 1 : 0);
    const out = runTurn(
      { event: "stop", prompt: payload.last_assistant_message ?? "", host: "codex", session, turnId: turnId(payload), facts, stopContinuations },
      { ...coreDeps(deps), emitted }
    );
    return bestStdout(out.actions);
  }

  if (event === "pre_bash" || event === "pre_edit") {
    const tool = payload.tool_name ?? (event === "pre_edit" ? "Edit" : "Bash");
    const args = payload.tool_input ?? {};
    const f = deps.collect?.(payload, event) ?? {};
    const toolEmitted = emittedFromHistory(f.sessionHistory ?? []);
    const out = runTool(
      { tool, args, host: "codex", session, turnId: turnId(payload), permission_mode: payload.permission_mode, sameFailureCount: f.sameFailureCount, editsSinceTest: f.editsSinceTest },
      { ...coreDeps(deps), emitted: toolEmitted }
    );
    return toolStdout(out.actions, args);
  }

  if (event === "post_compact" || event === "session_start") {
    const text = deps.openState?.(session);
    if (text) return { kind: "context", text };
    return { kind: "pass" };
  }

  if (event === "post_edit" || event === "post_bash") {
    if (!deps.ledger) return { kind: "pass" };
    const tool = normalizedToolName(payload.tool_name ?? (event === "post_bash" ? "Bash" : "edit"));
    const failed = payload.success === false || payload.is_error === true || payload.error !== undefined;
    const io = deps.ledger.io ?? defaultLedgerIo;
    const now = deps.ledger.now ?? deps.now ?? new Date().toISOString();
    recordToolResult(io, deps.ledger.path, {
      session,
      host: "codex",
      tool,
      ok: !failed,
      signature: failed ? payload.error ?? payload.tool_output ?? "tool failed" : undefined,
      now,
    });
    if (event === "post_bash" && !failed && isTestCommand(payload.tool_input?.command)) {
      appendRow(io, deps.ledger.path, {
        ts: now,
        host: "codex",
        session,
        event: "test_run",
        band: "PASS",
        action: "test_run",
        bytes_injected: 0,
        outcome: "pass",
        tool,
      });
    }
    return { kind: "pass" };
  }

  // interrupt: pass-by-default (I-3).
  return { kind: "pass" };
}

function toolStdout(actions: Action[], args: Record<string, unknown>): CodexStdout {
  let deny: Action | undefined;
  let rw: Action | undefined;
  for (const a of actions) {
    if (a.kind === "gate_deny") deny = a;
    else if (a.kind === "gate_rewrite") rw = a;
  }
  if (deny) return { kind: "block", reason: deny.reason ?? `[harness:${deny.ruleId}]` };
  if (rw?.rewrite) return { kind: "rewrite", input: { ...args, [rw.rewrite.key]: rw.rewrite.value } };
  return { kind: "pass" };
}

function hookEventName(event: CodexEvent): string {
  switch (event) {
    case "prompt": return "UserPromptSubmit";
    case "session_start": return "SessionStart";
    case "post_compact": return "PostCompact";
    case "pre_bash":
    case "pre_edit": return "PreToolUse";
    case "post_bash":
    case "post_edit": return "PostToolUse";
    case "stop": return "Stop";
    case "interrupt": return "Interrupt";
  }
}

export function serializeCodex(out: CodexStdout, event: CodexEvent = "prompt"): { stdout: string; exitCode: number } {
  switch (out.kind) {
    case "pass":
      return { stdout: "{}", exitCode: 0 };
    case "block":
      return { stdout: JSON.stringify({ decision: "block", reason: out.reason }), exitCode: 0 };
    case "context":
      // PostCompact only accepts common output fields. Codex re-injects context
      // through SessionStart(source=compact), so this legacy event must pass.
      if (event === "post_compact") {
        return { stdout: "{}", exitCode: 0 };
      }
      // Stop only accepts the common hook output shape. A context nudge at this
      // boundary must become a continuation prompt, not hookSpecificOutput.
      if (event === "stop") {
        return { stdout: JSON.stringify({ decision: "block", reason: out.text }), exitCode: 0 };
      }
      return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: hookEventName(event), additionalContext: out.text } }), exitCode: 0 };
    case "rewrite":
      return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: hookEventName(event), permissionDecision: "allow", updatedInput: out.input } }), exitCode: 0 };
  }
}
