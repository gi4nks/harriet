import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";

export interface PathResolutionOptions {
  homeDir?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  username?: string;
  configured?: string;
}

const GLOBAL_FILENAMES = ["config.yaml", "config.yml", "config.json", "rules.yaml"] as const;
export const PROJECT_CONFIG_FILENAMES = [".harriet.yaml", ".harriet.yml", ".harriet.json", "rules.yaml"] as const;

export function expandHome(filePath: string, homeDir = homedir()): string {
  if (filePath === "~") return homeDir;
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return join(homeDir, filePath.slice(2));
  }
  return filePath;
}

function sanitizeSuffix(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "user";
}

function currentUserSuffix(opts: PathResolutionOptions): string {
  if (opts.uid !== undefined && opts.uid >= 0) return String(opts.uid);
  if (opts.username) return sanitizeSuffix(opts.username);
  if (typeof process.getuid === "function") {
    try {
      return String(process.getuid());
    } catch {
      // fall through
    }
  }
  try {
    return sanitizeSuffix(userInfo().username);
  } catch {
    return sanitizeSuffix(opts.env?.USER ?? opts.env?.USERNAME ?? "user");
  }
}

/**
 * Ordered global configuration file candidates.
 * Explicit env overrides take precedence, followed by XDG config dir,
 * `~/.config/harriet/`, and legacy `~/.harriet/rules.yaml`.
 */
export function resolveGlobalConfigCandidates(opts: PathResolutionOptions = {}): string[] {
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  const candidates: string[] = [];

  if (env.HARRIET_CONFIG?.trim()) {
    candidates.push(expandHome(env.HARRIET_CONFIG.trim(), home));
  }

  const explicitDir = env.HARRIET_CONFIG_DIR?.trim() || env.HARRIET_HOME?.trim();
  if (explicitDir) {
    const dir = expandHome(explicitDir, home);
    for (const file of GLOBAL_FILENAMES) candidates.push(join(dir, file));
  }

  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) {
    const dir = join(expandHome(xdgConfig, home), "harriet");
    for (const file of GLOBAL_FILENAMES) candidates.push(join(dir, file));
  }

  const defaultConfigDir = join(home, ".config", "harriet");
  for (const file of GLOBAL_FILENAMES) candidates.push(join(defaultConfigDir, file));

  // Legacy fallback retained for seamless upgrades.
  candidates.push(join(home, ".harriet", "rules.yaml"));
  return [...new Set(candidates)];
}

export function resolveDefaultGlobalConfigPath(opts: PathResolutionOptions = {}): string {
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  if (env.HARRIET_CONFIG?.trim()) return expandHome(env.HARRIET_CONFIG.trim(), home);
  const explicitDir = env.HARRIET_CONFIG_DIR?.trim() || env.HARRIET_HOME?.trim();
  if (explicitDir) return join(expandHome(explicitDir, home), "config.yaml");
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) return join(expandHome(xdgConfig, home), "harriet", "config.yaml");
  return join(home, ".config", "harriet", "config.yaml");
}

export function resolveProjectConfigCandidates(cwd = process.cwd()): string[] {
  return PROJECT_CONFIG_FILENAMES.map((name) => join(cwd, name));
}

export function resolveStateDir(opts: PathResolutionOptions = {}): string {
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  if (opts.configured?.trim()) return expandHome(opts.configured.trim(), home);
  if (env.HARRIET_STATE_DIR?.trim()) return expandHome(env.HARRIET_STATE_DIR.trim(), home);
  if (env.HARRIET_HOME?.trim()) return join(expandHome(env.HARRIET_HOME.trim(), home), "ledger");
  if (env.XDG_STATE_HOME?.trim()) return join(expandHome(env.XDG_STATE_HOME.trim(), home), "harriet", "ledger");
  return join(home, ".local", "state", "harriet", "ledger");
}

export function resolveCacheDir(opts: PathResolutionOptions = {}): string {
  const home = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  if (opts.configured?.trim()) return expandHome(opts.configured.trim(), home);
  if (env.HARRIET_CACHE_DIR?.trim()) return expandHome(env.HARRIET_CACHE_DIR.trim(), home);
  if (env.XDG_CACHE_HOME?.trim()) return join(expandHome(env.XDG_CACHE_HOME.trim(), home), "harriet");
  return join(tmpdir(), `harriet-${currentUserSuffix(opts)}`);
}
