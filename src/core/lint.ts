import { lintRules } from "./policy.js";
import { resolveRuleSource } from "./rule-source.js";

export { lintRules } from "./policy.js";

export interface LintReport {
  ok: boolean;
  issues: string[];
}

export function lintRulesText(source: string): LintReport {
  const { rules, errors } = resolveRuleSource(source);
  return { ok: errors.length === 0 && lintRules(rules).length === 0, issues: [...errors, ...lintRules(rules)] };
}
