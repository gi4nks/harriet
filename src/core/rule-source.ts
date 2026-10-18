import { DEFAULT_RULES_SOURCE } from "./defaults.js";
import { parseRules, type Rule } from "./policy.js";

/** A leading `# extends: defaults` adds/overrides rules while keeping built-ins. */
export function resolveRuleSource(source: string): { rules: Rule[]; errors: string[] } {
  if (!/^\s*#\s*extends:\s*defaults\s*(?:\r?\n|$)/.test(source)) return parseRules(source);

  const customSource = source.replace(/^\s*#\s*extends:\s*defaults\s*(?:\r?\n|$)/, "");
  const builtins = parseRules(DEFAULT_RULES_SOURCE);
  const custom = parseRules(customSource);
  const merged = new Map(builtins.rules.map((rule) => [rule.id, rule]));
  for (const rule of custom.rules) merged.set(rule.id, rule);
  return { rules: [...merged.values()], errors: [...builtins.errors, ...custom.errors] };
}
