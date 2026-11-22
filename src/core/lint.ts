import { parseConfigLayer } from "../config/schema.js";
import { lintRules } from "./policy.js";
import { resolveRuleSource } from "./rule-source.js";

export { lintRules } from "./policy.js";

export interface LintReport {
  ok: boolean;
  issues: string[];
}

export function lintRulesText(source: string): LintReport {
  const layer = parseConfigLayer(source);
  const { rules, errors } = resolveRuleSource(source);
  const seen = new Set<string>();
  const dupIssues: string[] = [];
  for (const r of layer.rules) {
    if (seen.has(r.id)) dupIssues.push(`duplicate id: ${r.id}`);
    else seen.add(r.id);
  }
  const issues = [...new Set([...errors, ...dupIssues, ...lintRules(rules)])];
  return { ok: issues.length === 0, issues };
}
