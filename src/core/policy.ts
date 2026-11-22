import { parseYaml } from "../config/yaml.js";
import { matchGlob } from "./facts.js";
import type { Band, TurnFacts } from "./triage.js";

export type { TurnFacts } from "./triage.js";
export type HostId = "codex" | "claude-code" | "opencode" | "pi" | "antigravity";
export type Strength = "block" | "anchor-nudge" | "pass";

export type ActionKind =
  | "inject_nudge"
  | "inject_context"
  | "require_clarify"
  | "gate_deny"
  | "gate_rewrite"
  | "stop_veto"
  | "log_only";

export const ACTION_KINDS: readonly ActionKind[] = [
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
  source_touched?: boolean;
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

export const KNOWN_WHEN_KEYS: ReadonlySet<string> = new Set([
  "event",
  "touched",
  "source_touched",
  "substantive",
  "specs_present",
  "spec_touched",
  "spec_untouched",
  "tests_touched",
  "tests_untouched",
  "change_log_touched",
  "change_log_untouched",
  "band",
  "len_lt",
  "len_gte",
  "has_deictic",
  "intent",
  "structured_output",
  "missing_html",
  "completion_claim",
  "verification_missing",
  "same_failure_gte",
  "edits_since_test_gte",
  "tool",
  "arg_match",
]);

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

export const KNOWN_THEN_KEYS: ReadonlySet<string> = new Set([
  "action",
  "dedupe_scope",
  "text_ref",
  "text",
  "obligation",
  "reason",
  "budget",
  "rewrite_arg",
  "rewrite_value",
]);

export interface Rule {
  id: string;
  enabled?: boolean;
  allow_bypass_permissions?: boolean;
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
  inject_nudge: { codex: "anchor-nudge", "claude-code": "anchor-nudge", opencode: "anchor-nudge", pi: "anchor-nudge", antigravity: "anchor-nudge" },
  inject_context: { codex: "anchor-nudge", "claude-code": "anchor-nudge", opencode: "anchor-nudge", pi: "anchor-nudge", antigravity: "anchor-nudge" },
  require_clarify: { codex: "block", "claude-code": "anchor-nudge", opencode: "anchor-nudge", pi: "anchor-nudge", antigravity: "anchor-nudge" },
  gate_deny: { codex: "block", "claude-code": "block", opencode: "block", pi: "block", antigravity: "block" },
  gate_rewrite: { codex: "block", "claude-code": "block", opencode: "block", pi: "block", antigravity: "block" },
  stop_veto: { codex: "block", "claude-code": "block", opencode: "anchor-nudge", pi: "anchor-nudge", antigravity: "block" },
  log_only: { codex: "pass", "claude-code": "pass", opencode: "pass", pi: "pass", antigravity: "pass" },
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const KNOWN_RULE_KEYS = new Set(["id", "enabled", "allow_bypass_permissions", "allowBypassPermissions", "when", "then"]);

/** Normalize a raw rule object parsed from YAML/JSON into a typed `Rule`. */
export function normalizeRuleEntry(raw: unknown, indexLabel: string, errors: string[]): Rule | null {
  if (!isPlainObject(raw)) {
    errors.push(`rule ${indexLabel}: expected an object`);
    return null;
  }
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined;
  if (!id) {
    errors.push(`rule ${indexLabel}: missing or invalid \`id\``);
    return null;
  }

  for (const key of Object.keys(raw)) {
    if (!KNOWN_RULE_KEYS.has(key)) {
      errors.push(`rule ${id}: unknown key \`${key}\``);
    }
  }

  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    errors.push(`rule ${id}: enabled must be a boolean`);
    return null;
  }

  const bypassRaw = raw.allow_bypass_permissions ?? raw.allowBypassPermissions;
  if (bypassRaw !== undefined && typeof bypassRaw !== "boolean") {
    errors.push(`rule ${id}: allow_bypass_permissions must be a boolean`);
    return null;
  }

  const hasWhen = raw.when !== undefined;
  const hasThen = raw.then !== undefined;

  if (!hasWhen && !hasThen && (raw.enabled !== undefined || bypassRaw !== undefined)) {
    // Partial rule override: disable, re-enable from preset catalog, or patch allow_bypass_permissions.
    return {
      id,
      ...(raw.enabled !== undefined ? { enabled: raw.enabled } : {}),
      ...(bypassRaw !== undefined ? { allow_bypass_permissions: bypassRaw } : {}),
      when: {},
      then: { action: "log_only" },
    };
  }

  if (!isPlainObject(raw.when)) {
    errors.push(`rule ${id}: missing or invalid \`when\` map`);
    return null;
  }
  if (!isPlainObject(raw.then)) {
    errors.push(`rule ${id}: missing or invalid \`then\` map`);
    return null;
  }

  return {
    id,
    ...(raw.enabled !== undefined ? { enabled: raw.enabled } : {}),
    ...(bypassRaw !== undefined ? { allow_bypass_permissions: bypassRaw } : {}),
    when: raw.when as unknown as RuleWhen,
    then: raw.then as unknown as RuleThen,
  };
}

export function parseRules(source: string): { rules: Rule[]; errors: string[] } {
  const parsed = parseYaml(source);
  const errors = [...parsed.errors];
  const rules: Rule[] = [];

  if (parsed.value === null) return { rules, errors };

  const rawList = Array.isArray(parsed.value)
    ? parsed.value
    : isPlainObject(parsed.value) && Array.isArray(parsed.value.rules)
      ? parsed.value.rules
      : null;

  if (!rawList) {
    if (errors.length === 0) {
      errors.push("expected a YAML/JSON list of rules or a config object with `rules`");
    }
    return { rules, errors };
  }

  rawList.forEach((item, idx) => {
    const rule = normalizeRuleEntry(item, `#${idx + 1}`, errors);
    if (rule) rules.push(rule);
  });

  return { rules, errors };
}

function matchWhen(when: RuleWhen, band: Band, facts: TurnFacts, event: "prompt" | "stop"): boolean {
  if (when.event !== undefined && when.event !== event) return false;
  if (when.touched !== undefined) {
    if (facts.touchedPaths === null) return false;
    if (!facts.touchedPaths.some((p) => matchGlob(p, when.touched!))) return false;
  }
  if (when.source_touched !== undefined && facts.sourceTouched !== when.source_touched) return false;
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

const HAYSTACK_KEYS = ["command", "cmd", "CommandLine", "path", "file_path", "filePath", "AbsolutePath", "TargetFile", "target_file"] as const;

function argHaystack(tf: ToolFacts): string {
  for (const key of HAYSTACK_KEYS) {
    const value = tf.args[key];
    if (typeof value === "string") return value;
  }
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
      actions.push(toAction(r, `${r.id}|${opts.sessionId ?? ""}|${opts.turnId ?? ""}`));
      continue;
    }
    const scope = r.then.dedupe_scope ?? "session";
    const dedupeKey = scope === "none"
      ? `${r.id}|${opts.sessionId ?? ""}|${opts.turnId ?? ""}|${actions.length}`
      : `${r.id}|${opts.sessionId ?? ""}`;
    if (scope !== "none" && opts.emitted?.has(dedupeKey)) continue;
    actions.push(toAction(r, dedupeKey));
  }
  return actions;
}

function toAction(r: Rule, dedupeKey: string): Action {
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
  const matched = toolRules
    .filter((r) => matchToolWhen(r.when, tf))
    .filter(
      (r) => !(
        r.then.action === "gate_deny"
        && tf.permission_mode === "bypassPermissions"
        && r.allow_bypass_permissions !== false
      ),
    );
  const selected = selectByCategory(matched);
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
  const tool: Rule[] = [];

  for (const r of rules) {
    if (seenIds.has(r.id)) {
      issues.push(`duplicate id: ${r.id}`);
    } else {
      seenIds.add(r.id);
    }

    for (const key of Object.keys(r.when)) {
      if (!KNOWN_WHEN_KEYS.has(key)) {
        issues.push(`rule ${r.id}: unknown \`when\` key "${key}"`);
      }
    }
    for (const key of Object.keys(r.then)) {
      if (!KNOWN_THEN_KEYS.has(key)) {
        issues.push(`rule ${r.id}: unknown \`then\` key "${key}"`);
      }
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
    if (r.when.arg_match !== undefined) {
      try {
        new RegExp(r.when.arg_match);
      } catch {
        issues.push(`rule ${r.id}: invalid arg_match regex "${r.when.arg_match}"`);
      }
    }
    if (r.when.tool !== undefined) {
      for (const pat of r.when.tool.split("|").map((s) => s.trim()).filter(Boolean)) {
        try {
          new RegExp(`^${pat}$`);
        } catch {
          issues.push(`rule ${r.id}: invalid tool regex "${pat}"`);
        }
      }
    }
    if (isAlwaysTrue(r.when) && (r.then.action === "stop_veto" || r.then.action === "gate_deny")) {
      issues.push(`rule ${r.id}: always-true \`when\` with a blocking action (${r.then.action})`);
    }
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
