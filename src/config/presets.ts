import type { Rule } from "../core/policy.js";

export type PresetName = "safety" | "verification" | "spec-driven" | "clarify" | "artifacts";

export const DEFAULT_PRESETS: readonly PresetName[] = ["safety", "verification"];
export const ALL_PRESETS: readonly PresetName[] = ["safety", "verification", "spec-driven", "clarify", "artifacts"];

const SAFETY_RULES: Rule[] = [
  {
    id: "deny-destructive-shell",
    when: {
      tool: "Bash",
      arg_match: "(?:^|[\\s;&|])rm\\s+(?:-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)|--recursive\\s+--force|--force\\s+--recursive|-r\\s+-f|-f\\s+-r)|docker(?:\\s+|-)compose\\s+down\\s+-v",
    },
    then: { action: "gate_deny", reason: "Blocked by safety gate (destructive command)" },
  },
  {
    id: "deny-env-read",
    when: {
      tool: "Bash",
      arg_match: "(?:^|[\\s;&|])(?:cat|head|tail|less|more|grep|awk|sed|bat|source|\\.)\\s+[^\\n;|&]*\\.env(?:\\b|\\.)|(?:^|[;&|]\\s*)printenv\\b|(?:^|[;&|]\\s*)env\\s*$",
    },
    then: { action: "gate_deny", reason: "Blocked by safety gate (secrets exposure)" },
  },
  {
    id: "deny-env-read-tool",
    when: { tool: "Read", arg_match: "(?:^|[/\\\\])\\.env(?:\\.|$)" },
    then: { action: "gate_deny", reason: "Blocked by safety gate (secrets exposure)" },
  },
  {
    id: "deny-git-destructive",
    when: {
      tool: "Bash",
      arg_match: "git\\s+(?:reset\\s+--hard|clean\\s+(?:-[a-zA-Z]*f[a-zA-Z]*d|-[a-zA-Z]*d[a-zA-Z]*f|-f\\s+-d|-d\\s+-f)|checkout\\s+--)",
    },
    then: { action: "gate_deny", reason: "Blocked by safety gate (destructive git command)" },
  },
  {
    id: "deny-force-push",
    when: {
      tool: "Bash",
      arg_match: "(^|&&\\s*|\\|\\|\\s*|[;|&]\\s*)git\\s+(?:-C\\s+\\S+\\s+)?push\\b[^;&|]*(--force(?:-with-lease)?|\\s-f(?:\\s|$))",
    },
    then: { action: "gate_deny", reason: "Blocked by safety gate (force push)" },
  },
  {
    id: "dependency-review",
    when: { tool: "Bash", arg_match: "(npm|pnpm|yarn|bun)\\s+(install|add)" },
    then: { action: "log_only", reason: "Dependency change detected; review runtime dependency impact." },
  },
];

const VERIFICATION_RULES: Rule[] = [
  {
    id: "loop-break",
    allow_bypass_permissions: false,
    when: { tool: "Bash", same_failure_gte: 3 },
    then: {
      action: "gate_deny",
      reason: "3x identical failure. Switch strategy: read the failing assertion, reproduce minimally, or escalate to the user. Re-running is denied (budget).",
    },
  },
  {
    id: "test-after-edits",
    when: { edits_since_test_gte: 1 },
    then: {
      action: "inject_nudge",
      text: "Source edits are pending verification. Run the relevant tests before continuing.",
    },
  },
  {
    id: "completion-verification",
    when: { completion_claim: true, verification_missing: true },
    then: {
      action: "stop_veto",
      reason: "Before claiming completion, run the relevant tests and report their result.",
    },
  },
  {
    id: "tests-sync",
    when: { source_touched: true, substantive: true, tests_untouched: true },
    then: {
      action: "inject_nudge",
      text: "This source change has no matching test change. Add or update a focused regression test before continuing.",
    },
  },
];

const SPEC_DRIVEN_RULES: Rule[] = [
  {
    id: "spec-preflight",
    when: { event: "prompt", intent: "fix|implement|add", specs_present: true },
    then: {
      action: "inject_nudge",
      dedupe_scope: "none",
      text: "Before editing source, inspect the specification index and relevant contract. Update or add a spec if behavior changes; note 'Spec impact: none' for internal refactors.",
    },
  },
  {
    id: "spec-sync",
    when: { source_touched: true, substantive: true, spec_untouched: true, specs_present: true },
    then: {
      action: "stop_veto",
      reason: "Update the relevant behavior specification before stopping.",
    },
  },
];

const CLARIFY_RULES: Rule[] = [
  {
    id: "clarify-deictic",
    when: { band: "ambiguous", len_lt: 8, has_deictic: true },
    then: {
      action: "inject_nudge",
      text_ref: "templates/ask-one-question.md",
      text: "Ambiguous referent. Ask ONE targeted question naming the concrete candidate files or symbols in this workspace before editing. Do not assume.",
    },
  },
];

const ARTIFACT_RULES: Rule[] = [
  {
    id: "feature-report",
    when: { intent: "analyze|design", structured_output: true },
    then: {
      action: "inject_nudge",
      text_ref: "templates/html-report.md",
      text: "Structured analysis requested. Produce a self-contained HTML report in docs/ (tradeoffs + decision record). See templates/html-report.md.",
    },
  },
];

export const PRESETS: Record<PresetName, readonly Rule[]> = {
  safety: SAFETY_RULES,
  verification: VERIFICATION_RULES,
  "spec-driven": SPEC_DRIVEN_RULES,
  clarify: CLARIFY_RULES,
  artifacts: ARTIFACT_RULES,
};

function cloneRule(r: Rule): Rule {
  return {
    ...r,
    when: { ...r.when },
    then: { ...r.then },
  };
}

export function allPresetCatalog(): Map<string, Rule> {
  const map = new Map<string, Rule>();
  for (const name of ALL_PRESETS) {
    for (const rule of PRESETS[name]) {
      map.set(rule.id, cloneRule(rule));
    }
  }
  return map;
}

export function expandExtendsList(entries: readonly string[]): { presets: PresetName[]; errors: string[] } {
  const presets: PresetName[] = [];
  const errors: string[] = [];
  const seen = new Set<PresetName>();

  const push = (name: PresetName) => {
    if (!seen.has(name)) {
      seen.add(name);
      presets.push(name);
    }
  };

  for (const raw of entries) {
    const normalized = raw.trim().replace(/^preset:/, "");
    if (normalized === "defaults") {
      for (const p of DEFAULT_PRESETS) push(p);
    } else if (normalized === "all") {
      for (const p of ALL_PRESETS) push(p);
    } else if (normalized in PRESETS) {
      push(normalized as PresetName);
    } else {
      errors.push(`unknown preset in extends: "${raw}"`);
    }
  }

  return { presets, errors };
}

export function resolvePresetRules(entries: readonly string[] = DEFAULT_PRESETS): {
  rules: Rule[];
  catalog: Map<string, Rule>;
  errors: string[];
} {
  const { presets, errors } = expandExtendsList(entries);
  const rules: Rule[] = [];
  const seenIds = new Set<string>();

  for (const preset of presets) {
    for (const rule of PRESETS[preset]) {
      if (seenIds.has(rule.id)) continue;
      seenIds.add(rule.id);
      rules.push(cloneRule(rule));
    }
  }

  return { rules, catalog: allPresetCatalog(), errors };
}
