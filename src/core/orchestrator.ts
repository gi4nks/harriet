import { DEFAULT_CONFIG } from "../config/schema.js";
import { classifyOpen, type Band, type FactInput, type Locale } from "./triage.js";
import { evaluate, evaluateTool, type Action, type HostId, type Rule, type ToolFacts } from "./policy.js";
import { resolveRuleSource } from "./rule-source.js";
import { appendRow, type LedgerIo, type LedgerRecord } from "./ledger.js";

const DEFAULT_MAX_CONTINUATIONS = DEFAULT_CONFIG.limits.maxContinuations;
export const DEFAULT_NUDGE_BUDGET = DEFAULT_CONFIG.limits.nudgeBudgetBytes;

export interface TurnEvent {
  event?: "prompt" | "stop";
  prompt: string;
  host: HostId;
  session: string;
  turnId: number | string;
  facts?: FactInput;
  stopContinuations?: number;
}

export interface RunTurnDeps {
  rules?: Rule[];
  rulesSource?: string;
  budgets?: { maxContinuations?: number; nudgeBytes?: number };
  locales?: readonly Locale[];
  clarifyDeicticTokens?: number;
  /** Observe candidate actions without applying them. */
  observeOnly?: boolean;
  ledger?: { io: LedgerIo; path: string; now: string };
  sink?: (row: LedgerRecord) => void;
  emitted?: Set<string>;
}

export interface TurnOutcome {
  band: Band;
  /** Actions that remain enforceable after budgets and rollout mode. */
  actions: Action[];
  /** Candidate actions selected by policy, including actions suppressed by observe-only mode. */
  observedActions: Action[];
  continuations: number;
  rows: LedgerRecord[];
}

function resolveRules(deps: RunTurnDeps): Rule[] {
  if (deps.rules) return deps.rules;
  if (deps.rulesSource !== undefined) {
    const { rules, errors } = resolveRuleSource(deps.rulesSource);
    if (errors.length) throw new Error(`invalid rules: ${errors.join("; ")}`);
    return rules;
  }
  return [];
}

function baseRow(
  ts: string,
  event: TurnEvent,
  band: Band,
  extra: { action: string; rule_id?: string; bytes_injected?: number },
): LedgerRecord {
  const row: LedgerRecord = {
    ts,
    host: event.host,
    session: event.session,
    event: "turn",
    band,
    action: extra.action,
    bytes_injected: extra.bytes_injected ?? 0,
  };
  if (extra.rule_id !== undefined) row.rule_id = extra.rule_id;
  return row;
}

function actionTextBytes(action: Action): number {
  return new TextEncoder().encode(action.text ?? action.textRef ?? "").byteLength;
}

export function runTurn(event: TurnEvent, deps: RunTurnDeps = {}): TurnOutcome {
  const rules = resolveRules(deps);
  const { band, facts } = classifyOpen(event.prompt, event.facts ?? {}, {
    locales: deps.locales,
    clarifyDeicticTokens: deps.clarifyDeicticTokens,
  });
  const actions = evaluate(band, facts, rules, {
    sessionId: event.session,
    turnId: event.turnId,
    event: event.event ?? "prompt",
    emitted: deps.emitted,
  });

  const max = deps.budgets?.maxContinuations ?? DEFAULT_MAX_CONTINUATIONS;
  const existing = event.stopContinuations ?? 0;
  const nudgeBudget = deps.budgets?.nudgeBytes ?? DEFAULT_NUDGE_BUDGET;
  const spent = (facts.sessionHistory ?? []).reduce(
    (sum, r) => (r.action === "inject_nudge" || r.action === "inject_context" ? sum + (r.bytes_injected ?? 0) : sum),
    0,
  );
  const allowed: Action[] = [];
  let kept = 0;
  let capped = false;
  let spend = spent;
  for (const a of actions) {
    if (a.kind === "stop_veto") {
      if (existing + kept >= max) {
        capped = true;
        continue;
      }
      kept++;
    }
    if (a.kind === "inject_nudge" || a.kind === "inject_context") {
      const bytes = actionTextBytes(a);
      if (spend + bytes > nudgeBudget) continue;
      spend += bytes;
    }
    allowed.push(a);
  }

  const finalBand: Band = deps.observeOnly ? band : band === "GATE" && capped ? "PASS" : band;
  const observedActions = deps.observeOnly ? actions : allowed;
  const enforcedActions = deps.observeOnly ? [] : allowed;
  const ts = deps.ledger?.now ?? new Date().toISOString();

  const rows: LedgerRecord[] = observedActions.length === 0
    ? [baseRow(ts, event, finalBand, { action: "pass" })]
    : observedActions.map((a) => baseRow(ts, event, finalBand, {
        action: a.kind,
        rule_id: a.ruleId,
        bytes_injected: actionTextBytes(a),
      }));

  if (deps.ledger) {
    for (const row of rows) appendRow(deps.ledger.io, deps.ledger.path, row);
  } else if (deps.sink) {
    for (const row of rows) deps.sink(row);
  }

  return { band: finalBand, actions: enforcedActions, observedActions, continuations: deps.observeOnly ? 0 : kept, rows };
}

export interface ToolEvent {
  tool: string;
  args: Record<string, unknown>;
  host: HostId;
  session: string;
  turnId: number | string;
  permission_mode?: string;
  sameFailureCount?: number | null;
  editsSinceTest?: number | null;
}

export interface ToolOutcome {
  actions: Action[];
  observedActions: Action[];
  rows: LedgerRecord[];
}

export function runTool(event: ToolEvent, deps: RunTurnDeps = {}): ToolOutcome {
  const rules = resolveRules(deps);
  const tf: ToolFacts = {
    tool: event.tool,
    args: event.args,
    permission_mode: event.permission_mode,
    sameFailureCount: event.sameFailureCount,
    editsSinceTest: event.editsSinceTest,
  };
  const actions = evaluateTool(tf, rules, { sessionId: event.session, turnId: event.turnId });
  const ts = deps.ledger?.now ?? new Date().toISOString();
  const rows: LedgerRecord[] = actions.length === 0
    ? [{
        ts,
        host: event.host,
        session: event.session,
        event: "pre_tool",
        band: "PASS",
        action: "pass",
        bytes_injected: 0,
      }]
    : actions.map((a) => ({
        ts,
        host: event.host,
        session: event.session,
        event: "pre_tool",
        band: "GATE" as Band,
        action: a.kind,
        bytes_injected: 0,
        rule_id: a.ruleId,
      }));

  if (deps.ledger) {
    for (const row of rows) appendRow(deps.ledger.io, deps.ledger.path, row);
  } else if (deps.sink) {
    for (const row of rows) deps.sink(row);
  }

  return { actions: deps.observeOnly ? [] : actions, observedActions: actions, rows };
}
