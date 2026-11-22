import { resolveHarrietConfig } from "../config/schema.js";
import type { Rule } from "./policy.js";

export interface RuleLayers {
  /** Global policy. Legacy arrays without `# extends: defaults` replace built-ins. */
  globalSource?: string;
  /** Project policy overlays the effective global policy by rule ID. */
  projectSource?: string;
}

export interface ResolvedRuleSource {
  rules: Rule[];
  errors: string[];
}

/**
 * Resolve a single policy document (either a declarative config object or a rule list).
 * Legacy `# extends: defaults` is honored anywhere within leading comments.
 */
export function resolveRuleSource(source: string): { rules: Rule[]; errors: string[] } {
  const { rules, errors } = resolveHarrietConfig({ globalSource: source });
  return { rules, errors };
}

/** Resolve built-ins -> global policy -> project overrides. */
export function resolveRuleLayers(layers: RuleLayers): ResolvedRuleSource {
  const { rules, errors } = resolveHarrietConfig(layers);
  return { rules, errors };
}
