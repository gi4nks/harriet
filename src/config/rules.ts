import { existsSync as nodeExistsSync, readFileSync as nodeReadFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolveHarrietConfig, type HarrietConfig } from "../config/schema.js";
import { resolveGlobalConfigCandidates, resolveProjectConfigCandidates } from "../config/paths.js";
import type { Rule } from "../core/policy.js";

export interface RuleConfigIo {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string) => string;
}

export interface LoadRuleConfigOptions {
  homeDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  io?: RuleConfigIo;
  /** When supplied, this is the already-loaded global policy source. */
  globalSource?: string;
}

export interface LoadedRuleConfig {
  rules: Rule[];
  errors: string[];
  sources: string[];
}

export interface LoadedHarrietConfig extends LoadedRuleConfig {
  config: HarrietConfig;
}

const defaultIo: RuleConfigIo = {
  existsSync: (path) => nodeExistsSync(path),
  readFileSync: (path) => nodeReadFileSync(path, "utf8"),
};

/**
 * Load the effective host policy and configuration.
 * Global config supports env/XDG overrides (`$HARRIET_CONFIG`, `~/.config/harriet/config.yaml`)
 * with fallback to legacy `~/.harriet/rules.yaml`. Project config supports
 * `.harriet.yaml`, `.harriet.yml`, `.harriet.json`, and `rules.yaml`.
 */
export function loadHarrietConfig(options: LoadRuleConfigOptions = {}): LoadedHarrietConfig {
  const homeDir = options.homeDir ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const io = options.io ?? defaultIo;

  const globalCandidates = resolveGlobalConfigCandidates({ homeDir, env });
  const foundGlobalPath = globalCandidates.find((path) => io.existsSync(path));
  const projectCandidates = resolveProjectConfigCandidates(cwd);
  const projectPath = projectCandidates.find((path) => io.existsSync(path));

  let globalSource = options.globalSource;
  const sources: string[] = [];
  if (globalSource !== undefined) {
    sources.push(foundGlobalPath ?? globalCandidates[0]!);
  } else if (foundGlobalPath !== undefined) {
    globalSource = io.readFileSync(foundGlobalPath);
    sources.push(foundGlobalPath);
  }

  const projectSource = projectPath === undefined ? undefined : io.readFileSync(projectPath);
  if (projectPath) sources.push(projectPath);
  if (sources.length === 0) sources.push("built-in defaults");

  const resolved = resolveHarrietConfig({ globalSource, projectSource });
  return {
    config: resolved.config,
    rules: resolved.rules,
    errors: resolved.errors,
    sources,
  };
}

export function loadRuleConfig(options: LoadRuleConfigOptions = {}): LoadedRuleConfig {
  const loaded = loadHarrietConfig(options);
  return { rules: loaded.rules, errors: loaded.errors, sources: loaded.sources };
}
