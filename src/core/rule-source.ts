import { DEFAULT_RULES_SOURCE } from "./defaults.js";
import { parseRules, type Rule } from "./policy.js";

export interface RuleLayers {
  /** Global policy. Without `# extends: defaults`, it replaces built-ins. */
  globalSource?: string;
  /** Project policy overlays the effective global policy by rule ID. */
  projectSource?: string;
}

export interface ResolvedRuleSource {
  rules: Rule[];
  errors: string[];
}

function mergeRules(base: Rule[], overrides: Rule[]): Rule[] {
  const merged = new Map(base.map((rule) => [rule.id, rule]));
  for (const rule of overrides) {
    if (rule.enabled === false) merged.delete(rule.id);
    else merged.set(rule.id, rule);
  }
  return [...merged.values()].filter((rule) => rule.enabled !== false);
}

/** A leading `# extends: defaults` adds/overrides rules while keeping built-ins. */
export function resolveRuleSource(source: string): { rules: Rule[]; errors: string[] } {
  if (!/^\s*#\s*extends:\s*defaults\s*(?:\r?\n|$)/.test(source)) {
    const parsed = parseRules(source);
    return { ...parsed, rules: parsed.rules.filter((rule) => rule.enabled !== false) };
  }

  const customSource = source.replace(/^\s*#\s*extends:\s*defaults\s*(?:\r?\n|$)/, "");
  const builtins = parseRules(DEFAULT_RULES_SOURCE);
  const custom = parseRules(customSource);
  return {
    rules: mergeRules(builtins.rules, custom.rules),
    errors: [...builtins.errors, ...custom.errors],
  };
}

/** Resolve built-ins -> global policy -> project overrides. */
export function resolveRuleLayers(layers: RuleLayers): ResolvedRuleSource {
  let rules = parseRules(DEFAULT_RULES_SOURCE).rules;
  const errors: string[] = [];

  if (layers.globalSource !== undefined) {
    const global = resolveRuleSource(layers.globalSource);
    rules = global.rules;
    errors.push(...global.errors);
  }

  if (layers.projectSource !== undefined) {
    const project = parseRules(layers.projectSource);
    rules = mergeRules(rules, project.rules);
    errors.push(...project.errors);
  }

  return { rules, errors };
}
