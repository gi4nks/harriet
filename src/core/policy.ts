import { matchGlob } from "./facts.js";
import type { Band, TurnFacts } from "./triage.js";

export type { TurnFacts } from "./triage.js";
export type HostId = "codex" | "opencode" | "pi";
export type Strength = "block" | "anchor-nudge" | "pass";

export type ActionKind =
  | "inject_nudge"
  | "inject_context"
  | "require_clarify"
  | "gate_deny"
  | "gate_rewrite"
  | "stop_veto"
  | "log_only";

const ACTION_KINDS: readonly ActionKind[] = [
  "inject_nudge",
  "inject_context",
  "require_clarify",
  "gate_deny",
  "gate_rewrite",
  "stop_veto",
  "log_only",
];

export interface RuleWhen {
  event?: "prompt" | "stop";
  touched?: string;
  substantive?: boolean;
  specs_present?: boolean;
  spec_touched?: boolean;
  spec_untouched?: boolean;
  tests_touched?: boolean;
  tests_untouched?: boolean;
  change_log_touched?: boolean;
  change_log_untouched?: boolean;
  band?: string;
  len_lt?: number;
  len_gte?: number;
  has_deictic?: boolean;
  intent?: string;
  structured_output?: boolean;
  missing_html?: boolean;
  completion_claim?: boolean;
  verification_missing?: boolean;
  same_failure_gte?: number;
  edits_since_test_gte?: number;
  tool?: string;
  arg_match?: string;
}

export interface RuleThen {
  action: ActionKind;
  dedupe_scope?: "session" | "none";
  text_ref?: string;
  text?: string;
  obligation?: string;
  reason?: string;
  budget?: number;
  rewrite_arg?: string;
  rewrite_value?: string;
}

export interface Rule {
  id: string;
  enabled?: boolean;
  when: RuleWhen;
  then: RuleThen;
}

export interface Action {
  ruleId: string;
  kind: ActionKind;
  dedupeKey: string;
  budget: number;
  textRef?: string;
  text?: string;
  obligation?: string;
  reason?: string;
  rewrite?: { key: string; value: string };
  enforcement: Record<HostId, Strength>;
}

export interface PolicyEvaluateOptions {
  sessionId?: string;
  turnId?: number | string;
  event?: "prompt" | "stop";
  emitted?: Set<string>;
}

export const ENFORCEMENT: Record<ActionKind, Record<HostId, Strength>> = {
  inject_nudge: { codex: "anchor-nudge", opencode: "anchor-nudge", pi: "anchor-nudge" },
  inject_context: { codex: "anchor-nudge", opencode: "anchor-nudge", pi: "anchor-nudge" },
  require_clarify: { codex: "block", opencode: "anchor-nudge", pi: "anchor-nudge" },
  gate_deny: { codex: "block", opencode: "block", pi: "block" },
  gate_rewrite: { codex: "block", opencode: "block", pi: "block" },
  stop_veto: { codex: "block", opencode: "anchor-nudge", pi: "anchor-nudge" },
  log_only: { codex: "pass", opencode: "pass", pi: "pass" },
};

const CATEGORY: Record<ActionKind, "prompt" | "tool" | "stop" | "log"> = {
  inject_nudge: "prompt",
  inject_context: "prompt",
  require_clarify: "prompt",
  gate_deny: "tool",
  gate_rewrite: "tool",
  stop_veto: "stop",
  log_only: "log",
};

const PRIORITY: ActionKind[] = [
  "gate_deny",
  "gate_rewrite",
  "stop_veto",
  "require_clarify",
  "inject_nudge",
  "inject_context",
  "log_only",
];

function unquote(v: string): string {
  const s = v.trim();
  if (s.length >= 2 && (s.startsWith('"') && s.endsWith('"') || s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function coerce(v: string): string | number | boolean {
  const t = v.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return unquote(t);
}

function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let inQuote: string | null = null;
  let depth = 0;
  for (const ch of s) {
    if (inQuote) {
      buf += ch;
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      buf += ch;
    } else if (ch === "{") {
      depth++;
      buf += ch;
    } else if (ch === "}") {
      depth--;
      buf += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf);
  return parts;
}

function parseFlow(raw: string): { value?: Record<string, string | number | boolean>; error?: string } {
  const s = raw.trim();
  if (!s.startsWith("{") || !s.endsWith("}")) {
    return { error: `expected a flow map { ... }, got: ${raw}` };
  }
  const inner = s.slice(1, -1).trim();
  const out: Record<string, string | number | boolean> = {};
  if (!inner) return { value: out };
  for (const entry of splitTopLevel(inner)) {
    const idx = entry.indexOf(":");
    if (idx === -1) return { error: `bad key/value: ${entry}` };
    const key = unquote(entry.slice(0, idx).trim());
    const val = coerce(entry.slice(idx + 1));
    out[key] = val;
  }
  return { value: out };
}

function isIdLine(t: string): boolean {
  return /^-\s+id\s*:/.test(t);
}

export function parseRules(source: string): { rules: Rule[]; errors: string[] } {
  const rules: Rule[] = [];
  const errors: string[] = [];
  let current: Partial<Rule> | null = null;

  const finalize = () => {
    if (!current) return;
    const id = current.id;
    const when = current.when;
    const then = current.then;
    if (!id) {
      errors.push(`rule without an id`);
    } else if (current.enabled !== undefined && typeof current.enabled !== "boolean") {
      errors.push(`rule ${id}: enabled must be a boolean`);
    } else if (current.enabled === false && !when && !then) {
      // A disabled-only entry is a valid override that removes a built-in rule.
      rules.push({ id, enabled: false, when: {}, then: { action: "log_only" } });
    } else if (!when) {
      errors.push(`rule ${id}: missing \`when\``);
    } else if (!then) {
      errors.push(`rule ${id}: missing \`then\``);
    } else {
      rules.push({ id, when, then });
    }
    current = null;
  };

  const lines = source.split(/\r?\n/);
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;

    if (isIdLine(t)) {
      finalize();
      const colon = t.indexOf(":");
      current = { id: unquote(t.slice(colon + 1)) };
      continue;
    }

    const colon = t.indexOf(":");
    if (colon === -1) {
      errors.push(`cannot parse line: ${t}`);
      continue;
    }
    const key = t.slice(0, colon).trim();
    const rest = t.slice(colon + 1);

    if (!current) {
      errors.push(`\`${key}\` outside of a rule: ${t}`);
      continue;
    }

    if (key === "enabled") {
      current.enabled = coerce(rest) as boolean;
    } else if (key === "when" || key === "then") {
      const flow = parseFlow(rest);
      if (flow.error) {
        errors.push(`rule ${current.id ?? "?"} \`${key}\`: ${flow.error}`);
      } else if (key === "when") {
        current.when = flow.value as RuleWhen;
      } else {
        current.then = flow.value as unknown as RuleThen;
      }
    } else {
      errors.push(`rule ${current.id ?? "?"}: unknown key \`${key}\``);
    }
  }
  finalize();
  return { rules, errors };
}

function matchWhen(when: RuleWhen, band: Band, facts: TurnFacts, event: "prompt" | "stop"): boolean {
  if (when.event !== undefined && when.event !== event) return false;
  if (when.touched !== undefined) {
    if (facts.touchedPaths === null) return false;
    if (!facts.touchedPaths.some((p) => matchGlob(p, when.touched!))) return false;
  }
  if (when.substantive !== undefined && facts.substantive !== when.substantive) return false;
  if (when.specs_present !== undefined && facts.specsPresent !== when.specs_present) return false;
  if (when.spec_touched !== undefined && facts.specTouched !== when.spec_touched) return false;
  if (when.spec_untouched !== undefined && facts.specUntouched !== when.spec_untouched) return false;
  if (when.tests_touched !== undefined && facts.testsTouched !== when.tests_touched) return false;
  if (when.tests_untouched !== undefined && facts.testsUntouched !== when.tests_untouched) return false;
  if (when.change_log_touched !== undefined && facts.changeLogTouched !== when.change_log_touched) return false;
  if (when.change_log_untouched !== undefined && facts.changeLogUntouched !== when.change_log_untouched) return false;
  if (when.band !== undefined) {
    const target = when.band === "ambiguous" ? "REQUIRE" : when.band;
    if (target !== band) return false;
  }
  if (when.len_lt !== undefined && !(facts.promptTokenCount < when.len_lt)) return false;
  if (when.len_gte !== undefined && !(facts.promptTokenCount >= when.len_gte)) return false;
  if (when.has_deictic !== undefined && facts.hasDeictic !== when.has_deictic) return false;
  if (when.intent !== undefined) {
    const set = when.intent.split("|").map((s) => s.trim());
    if (facts.verbClass === null || !set.includes(facts.verbClass)) return false;
  }
  if (when.structured_output !== undefined && facts.artifactHasStructuredAnalysis !== when.structured_output) return false;
  if (when.missing_html !== undefined && facts.artifactMissingHtml !== when.missing_html) return false;
  if (when.completion_claim !== undefined && facts.completionClaim !== when.completion_claim) return false;
  if (when.verification_missing !== undefined && facts.verificationMissing !== when.verification_missing) return false;
  if (when.same_failure_gte !== undefined) {
    if (facts.sameFailureCount === null || facts.sameFailureCount < when.same_failure_gte) return false;
  }
  if (when.edits_since_test_gte !== undefined) {
    if (facts.editsSinceTest === null || facts.editsSinceTest < when.edits_since_test_gte) return false;
  }
  return true;
}

export interface ToolFacts {
  tool: string;
  args: Record<string, unknown>;
  permission_mode?: string;
  sameFailureCount?: number | null;
  editsSinceTest?: number | null;
}

function argHaystack(tf: ToolFacts): string {
  if (typeof tf.args.command === "string") return tf.args.command;
  if (typeof tf.args.path === "string") return tf.args.path;
  return JSON.stringify(tf.args);
}

function toolNameMatches(pattern: string, tool: string): boolean {
  try {
    return new RegExp(`^${pattern}$`).test(tool);
  } catch {
    return pattern === tool;
  }
}

function matchToolWhen(cond: RuleWhen, tf: ToolFacts): boolean {
  if (cond.tool !== undefined) {
    const set = cond.tool.split("|").map((s) => s.trim()).filter(Boolean);
    if (!set.some((p) => toolNameMatches(p, tf.tool))) return false;
  }
  if (cond.arg_match !== undefined) {
    const hay = argHaystack(tf);
    let hit: boolean;
    try {
      hit = new RegExp(cond.arg_match).test(hay);
    } catch {
      hit = hay.includes(cond.arg_match);
    }
    if (!hit) return false;
  }
  if (cond.same_failure_gte !== undefined) {
    if (tf.sameFailureCount === undefined || tf.sameFailureCount === null || tf.sameFailureCount < cond.same_failure_gte) return false;
  }
  if (cond.edits_since_test_gte !== undefined) {
    if (tf.editsSinceTest === undefined || tf.editsSinceTest === null || tf.editsSinceTest < cond.edits_since_test_gte) return false;
  }
  return true;
}

function isToolOnly(when: RuleWhen): boolean {
  return when.tool !== undefined || when.arg_match !== undefined;
}

function selectByCategory(matched: Rule[]): Rule[] {
  const byCategory = new Map<string, Rule>();
  for (const r of matched) {
    const cat = CATEGORY[r.then.action];
    if (cat === "prompt" || cat === "log") continue;
    const existing = byCategory.get(cat);
    if (!existing || PRIORITY.indexOf(r.then.action) < PRIORITY.indexOf(existing.then.action)) {
      byCategory.set(cat, r);
    }
  }
  const winners = [...byCategory.values()];
  const selected: Rule[] = [];
  for (const r of matched) {
    const cat = CATEGORY[r.then.action];
    if (cat === "prompt" || cat === "log") selected.push(r);
    else if (winners.includes(r)) selected.push(r);
  }
  return selected;
}

function rulesToActions(selected: Rule[], opts: PolicyEvaluateOptions): Action[] {
  const actions: Action[] = [];
  for (const r of selected) {
    const cat = CATEGORY[r.then.action];
    if (cat === "tool") {
      actions.push(toAction(r, opts, `${r.id}|${opts.sessionId ?? ""}|${opts.turnId ?? ""}`));
      continue;
    }
    const scope = r.then.dedupe_scope ?? "session";
    const dedupeKey = scope === "none"
      ? `${r.id}|${opts.sessionId ?? ""}|${opts.turnId ?? ""}|${actions.length}`
      : `${r.id}|${opts.sessionId ?? ""}`;
    if (scope !== "none" && opts.emitted?.has(dedupeKey)) continue;
    actions.push(toAction(r, opts, dedupeKey));
  }
  return actions;
}

function toAction(r: Rule, opts: PolicyEvaluateOptions, dedupeKey: string): Action {
  return {
    ruleId: r.id,
    kind: r.then.action,
    dedupeKey,
    budget: r.then.budget ?? 1,
    textRef: r.then.text_ref,
    text: r.then.text,
    obligation: r.then.obligation,
    reason: r.then.reason,
    rewrite: r.then.rewrite_arg !== undefined ? { key: r.then.rewrite_arg, value: r.then.rewrite_value ?? "" } : undefined,
    enforcement: ENFORCEMENT[r.then.action],
  };
}

export function emittedFromHistory(history: TurnFacts["sessionHistory"]): Set<string> {
  const set = new Set<string>();
  for (const r of history) {
    if (r.rule_id) set.add(`${r.rule_id}|${r.session ?? ""}`);
  }
  return set;
}

export function evaluate(band: Band, facts: TurnFacts, rules: Rule[] = [], opts: PolicyEvaluateOptions = {}): Action[] {
  const promptRules = rules.filter((r) => r.enabled !== false && !isToolOnly(r.when));
  const matched = promptRules.filter((r) => matchWhen(r.when, band, facts, opts.event ?? "prompt"));
  return rulesToActions(selectByCategory(matched), opts);
}

export function evaluateTool(tf: ToolFacts, rules: Rule[] = [], opts: PolicyEvaluateOptions = {}): Action[] {
  const toolRules = rules.filter((r) => r.enabled !== false && isToolOnly(r.when));
  const matched = toolRules.filter((r) => matchToolWhen(r.when, tf));
  const selected = selectByCategory(matched).filter(
    (r) => !(r.then.action === "gate_deny" && tf.permission_mode === "bypassPermissions")
  );
  return rulesToActions(selected, opts);
}

function signature(v: unknown): string {
  if (v && typeof v === "object") {
    return JSON.stringify(v, Object.keys(v as object).sort());
  }
  return JSON.stringify(v ?? null);
}

function isAlwaysTrue(when: RuleWhen): boolean {
  return Object.keys(when).length === 0;
}

export function lintRules(rules: Rule[]): string[] {
  const issues: string[] = [];
  const seenIds = new Set<string>();
  const blocking: Rule[] = [];
  const tool: Rule[] = [];

  for (const r of rules) {
    if (seenIds.has(r.id)) {
      issues.push(`duplicate id: ${r.id}`);
    } else {
      seenIds.add(r.id);
    }
    if (!ACTION_KINDS.includes(r.then.action)) {
      issues.push(`unknown action "${r.then.action}" in rule ${r.id}`);
      continue;
    }
    if (r.when.event !== undefined && !["prompt", "stop"].includes(r.when.event)) {
      issues.push(`rule ${r.id}: event must be "prompt" or "stop"`);
    }
    if (r.then.dedupe_scope !== undefined && !["session", "none"].includes(r.then.dedupe_scope)) {
      issues.push(`rule ${r.id}: dedupe_scope must be "session" or "none"`);
    }
    if (isAlwaysTrue(r.when) && (r.then.action === "stop_veto" || r.then.action === "gate_deny")) {
      issues.push(`rule ${r.id}: always-true \`when\` with a blocking action (${r.then.action})`);
    }
    if (r.then.action === "stop_veto") blocking.push(r);
    if (r.then.action === "gate_deny" || r.then.action === "gate_rewrite") tool.push(r);
  }

  for (let i = 0; i < tool.length; i++) {
    for (let j = i + 1; j < tool.length; j++) {
      const a = tool[i]!;
      const b = tool[j]!;
      const conflicting = a.then.action !== b.then.action && signature(a.when) === signature(b.when);
      if (conflicting) {
        issues.push(`non-commutative rule pair: ${a.id} (${a.then.action}) vs ${b.id} (${b.then.action}) on the same \`when\``);
      }
    }
  }

  return issues;
}
