import { existsSync as nodeExistsSync, readFileSync as nodeReadFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveRuleLayers } from "../core/rule-source.js";
import type { Rule } from "../core/policy.js";

export interface RuleConfigIo {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string) => string;
}

export interface LoadRuleConfigOptions {
  homeDir?: string;
  cwd?: string;
  io?: RuleConfigIo;
  /** When supplied, this is the already-loaded global policy source. */
  globalSource?: string;
}

export interface LoadedRuleConfig {
  rules: Rule[];
  errors: string[];
  sources: string[];
}

const defaultIo: RuleConfigIo = {
  existsSync: (path) => nodeExistsSync(path),
  readFileSync: (path) => nodeReadFileSync(path, "utf8"),
};

/**
 * Load the effective host policy. Global policy retains the historical
 * replacement/`# extends: defaults` behavior; project policy overlays it by ID.
 * `.harriet.yaml` is the preferred project filename, with `rules.yaml` kept
 * as a compatibility alias.
 */
export function loadRuleConfig(options: LoadRuleConfigOptions = {}): LoadedRuleConfig {
  const homeDir = options.homeDir ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const io = options.io ?? defaultIo;
  const globalPath = join(homeDir, ".harriet", "rules.yaml");
  const projectCandidates = [join(cwd, ".harriet.yaml"), join(cwd, "rules.yaml")];
  const projectPath = projectCandidates.find((path) => io.existsSync(path));

  let globalSource = options.globalSource;
  const sources: string[] = [];
  if (globalSource !== undefined) {
    sources.push(globalPath);
  } else if (io.existsSync(globalPath)) {
    globalSource = io.readFileSync(globalPath);
    sources.push(globalPath);
  }

  const projectSource = projectPath === undefined ? undefined : io.readFileSync(projectPath);
  if (projectPath) sources.push(projectPath);
  if (sources.length === 0) sources.push("built-in defaults");

  const resolved = resolveRuleLayers({ globalSource, projectSource });
  return { ...resolved, sources };
}
