import { invalidateFactsCache, defaultCacheIo, type CacheIo } from "../core/facts-cache.js";
import { appendRow, defaultLedgerIo, recordToolResult, type LedgerIo } from "../core/ledger.js";
import { runTool, runTurn } from "../core/orchestrator.js";
import { ENFORCEMENT, emittedFromHistory, type Action, type Rule, type Strength } from "../core/policy.js";
import { isTestCommand } from "../core/test-commands.js";
import type { FactInput, Locale } from "../core/triage.js";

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
  budgets?: { maxContinuations?: number; nudgeBytes?: number };
  locales?: readonly Locale[];
  clarifyDeicticTokens?: number;
  testCommandPatterns?: readonly string[];
  openState?: (session: string) => string | undefined;
  ledger?: { io?: LedgerIo; path: string; now?: string };
  cachePath?: string;
  cacheIo?: CacheIo;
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
    ledger: deps.ledger
      ? { io: deps.ledger.io ?? defaultLedgerIo, path: deps.ledger.path, now: deps.ledger.now ?? new Date().toISOString() }
      : undefined,
    budgets: deps.budgets,
    locales: deps.locales,
    clarifyDeicticTokens: deps.clarifyDeicticTokens,
    observeOnly: deps.observeOnly,
  };
}

function turnId(payload: CodexPayload): number | string {
  return payload.turn_id ?? 0;
}

function normalizedToolName(name: string): string {
  return name.toLowerCase().replace(/^(apply_patch|write|edit)$/, "edit");
}

function formatContextNudge(a: Action): string {
  const body = a.text ?? (a.textRef ? `see ${a.textRef}` : "");
  return `[harriet:${a.ruleId}]${body ? " " + body : ""}`;
}

function bestStdout(actions: Action[]): CodexStdout {
  let blockBest: { out: CodexStdout; rank: number } | null = null;
  const contexts: string[] = [];

  for (const a of actions) {
    const strength = ENFORCEMENT[a.kind].codex;
    if (strength === "block") {
      if (a.kind === "gate_rewrite" && a.rewrite) {
        if (!blockBest) blockBest = { out: { kind: "rewrite", input: { [a.rewrite.key]: a.rewrite.value } }, rank: 0 };
      } else {
        return { kind: "block", reason: a.reason ?? `[harriet:${a.ruleId}]` };
      }
    } else if (strength === "anchor-nudge") {
      contexts.push(formatContextNudge(a));
    }
  }

  if (blockBest && STRENGTH_RANK.block === blockBest.rank) return blockBest.out;
  if (contexts.length > 0) return { kind: "context", text: contexts.join("\n") };
  return { kind: "pass" };
}

export function handleCodexEvent(event: CodexEvent, payload: CodexPayload, deps: AdapterDeps): CodexStdout {
  const session = payload.session_id ?? "";

  if (event === "prompt") {
    const facts = deps.collect?.(payload, event) ?? {};
    const emitted = emittedFromHistory(facts.sessionHistory ?? []);
    const out = runTurn(
      { prompt: payload.prompt ?? "", host: "codex", session, turnId: turnId(payload), facts },
      { ...coreDeps(deps), emitted },
    );
    return bestStdout(out.actions);
  }

  if (event === "stop") {
    const facts = deps.collect?.(payload, event) ?? {};
    const emitted = emittedFromHistory(facts.sessionHistory ?? []);
    const stopContinuations = deps.stopContinuations ?? (payload.stop_hook_active ? 1 : 0);
    const out = runTurn(
      {
        event: "stop",
        prompt: payload.last_assistant_message ?? "",
        host: "codex",
        session,
        turnId: turnId(payload),
        facts,
        stopContinuations,
      },
      { ...coreDeps(deps), emitted },
    );
    return bestStdout(out.actions);
  }

  if (event === "pre_bash" || event === "pre_edit") {
    const tool = payload.tool_name ?? (event === "pre_edit" ? "Edit" : "Bash");
    const args = payload.tool_input ?? {};
    const f = deps.collect?.(payload, event) ?? {};
    const toolEmitted = emittedFromHistory(f.sessionHistory ?? []);
    const out = runTool(
      {
        tool,
        args,
        host: "codex",
        session,
        turnId: turnId(payload),
        permission_mode: payload.permission_mode,
        sameFailureCount: f.sameFailureCount,
        editsSinceTest: f.editsSinceTest,
      },
      { ...coreDeps(deps), emitted: toolEmitted },
    );
    return toolStdout(out.actions, args);
  }

  if (event === "post_compact" || event === "session_start") {
    const text = deps.openState?.(session);
    if (text) return { kind: "context", text };
    return { kind: "pass" };
  }

  if (event === "post_edit" || event === "post_bash") {
    if (deps.cachePath) invalidateFactsCache(deps.cachePath, deps.cacheIo ?? defaultCacheIo);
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
    if (event === "post_bash" && !failed && isTestCommand(payload.tool_input?.command, deps.testCommandPatterns)) {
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

  return { kind: "pass" };
}

function toolStdout(actions: Action[], args: Record<string, unknown>): CodexStdout {
  let deny: Action | undefined;
  let rw: Action | undefined;
  for (const a of actions) {
    if (a.kind === "gate_deny") deny = a;
    else if (a.kind === "gate_rewrite") rw = a;
  }
  if (deny) return { kind: "block", reason: deny.reason ?? `[harriet:${deny.ruleId}]` };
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
      if (event === "post_compact") {
        return { stdout: "{}", exitCode: 0 };
      }
      if (event === "stop") {
        return { stdout: JSON.stringify({ decision: "block", reason: out.text }), exitCode: 0 };
      }
      return {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: hookEventName(event), additionalContext: out.text } }),
        exitCode: 0,
      };
    case "rewrite":
      return {
        stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: hookEventName(event), permissionDecision: "allow", updatedInput: out.input } }),
        exitCode: 0,
      };
  }
}
