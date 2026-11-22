import { normalizeRuleEntry, type Rule } from "../core/policy.js";
import { DEFAULT_TEST_COMMAND_PATTERNS } from "../core/test-commands.js";
import type { Locale } from "../core/triage.js";
import { allPresetCatalog, DEFAULT_PRESETS, resolvePresetRules } from "./presets.js";
import { parseYaml } from "./yaml.js";

export type HarrietMode = "enforce" | "observe";

export interface HarrietPathsConfig {
  source: string[];
  tests: string[];
  specs: string[];
  changelog: string[];
}

export interface HarrietDetectionConfig {
  locales: Locale[];
  substantiveDiffLines: number;
  testCommands: string[];
}

export interface HarrietLimitsConfig {
  clarifyDeicticTokens: number;
  featureReportMaxChars: number;
  patchLines: number;
  sameFailureLimit: number;
  maxContinuations: number;
  openStateMaxChars: number;
  nudgeBudgetBytes: number;
  gitTimeoutMs: number;
  factsCacheTtlMs: number;
}

export interface HarrietStorageConfig {
  stateDir?: string;
  cacheDir?: string;
}

export interface HarrietConfig {
  version: 1;
  mode: HarrietMode;
  extends: string[];
  paths: HarrietPathsConfig;
  detection: HarrietDetectionConfig;
  limits: HarrietLimitsConfig;
  storage: HarrietStorageConfig;
  rules: Rule[];
}

export const DEFAULT_CONFIG: HarrietConfig = {
  version: 1,
  mode: "enforce",
  extends: [...DEFAULT_PRESETS],
  paths: {
    source: ["src/**", "packages/**/src/**"],
    tests: ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"],
    specs: ["docs/specs/**"],
    changelog: ["CHANGELOG.md", "docs/changelog/**"],
  },
  detection: {
    locales: ["en"],
    substantiveDiffLines: 20,
    testCommands: [...DEFAULT_TEST_COMMAND_PATTERNS],
  },
  limits: {
    clarifyDeicticTokens: 8,
    featureReportMaxChars: 500,
    patchLines: 20,
    sameFailureLimit: 3,
    maxContinuations: 1,
    openStateMaxChars: 2500,
    nudgeBudgetBytes: 500,
    gitTimeoutMs: 1000,
    factsCacheTtlMs: 3000,
  },
  storage: {},
  rules: [],
};

const KNOWN_TOP_KEYS = new Set(["version", "mode", "extends", "paths", "detection", "limits", "storage", "rules"]);
const KNOWN_PATH_KEYS = new Set(["source", "tests", "specs", "changelog"]);
const KNOWN_DETECTION_KEYS = new Set(["locales", "substantiveDiffLines", "testCommands"]);
const KNOWN_LIMIT_KEYS = new Set([
  "clarifyDeicticTokens",
  "featureReportMaxChars",
  "patchLines",
  "sameFailureLimit",
  "maxContinuations",
  "openStateMaxChars",
  "nudgeBudgetBytes",
  "gitTimeoutMs",
  "factsCacheTtlMs",
]);
const KNOWN_STORAGE_KEYS = new Set(["stateDir", "cacheDir"]);
const SUPPORTED_LOCALES = new Set<Locale>(["en", "it"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function cloneConfig(c: HarrietConfig): HarrietConfig {
  return {
    version: c.version,
    mode: c.mode,
    extends: [...c.extends],
    paths: {
      source: [...c.paths.source],
      tests: [...c.paths.tests],
      specs: [...c.paths.specs],
      changelog: [...c.paths.changelog],
    },
    detection: {
      locales: [...c.detection.locales],
      substantiveDiffLines: c.detection.substantiveDiffLines,
      testCommands: [...c.detection.testCommands],
    },
    limits: { ...c.limits },
    storage: { ...c.storage },
    rules: c.rules.map((r) => ({ ...r, when: { ...r.when }, then: { ...r.then } })),
  };
}

function asStringArray(val: unknown, label: string, errors: string[]): string[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) {
    errors.push(`${label} must be an array of strings`);
    return undefined;
  }
  return val;
}

export interface ParsedConfigLayer {
  isLegacyArray: boolean;
  hasLegacyExtendsDefaults: boolean;
  hasExplicitExtends: boolean;
  configPatch: {
    mode?: HarrietMode;
    extends?: string[];
    paths?: Partial<HarrietPathsConfig>;
    detection?: Partial<HarrietDetectionConfig>;
    limits?: Partial<HarrietLimitsConfig>;
    storage?: Partial<HarrietStorageConfig>;
  };
  rules: Rule[];
  errors: string[];
}

export function parseConfigLayer(source: string): ParsedConfigLayer {
  const parsed = parseYaml(source);
  const errors = [...parsed.errors];
  const empty: ParsedConfigLayer = {
    isLegacyArray: false,
    hasLegacyExtendsDefaults: parsed.hasLegacyExtendsDefaults,
    hasExplicitExtends: false,
    configPatch: {},
    rules: [],
    errors,
  };

  if (parsed.value === null) return empty;

  if (Array.isArray(parsed.value)) {
    const rules: Rule[] = [];
    parsed.value.forEach((item, idx) => {
      const r = normalizeRuleEntry(item, `#${idx + 1}`, errors);
      if (r) rules.push(r);
    });
    return {
      isLegacyArray: true,
      hasLegacyExtendsDefaults: parsed.hasLegacyExtendsDefaults,
      hasExplicitExtends: parsed.hasLegacyExtendsDefaults,
      configPatch: parsed.hasLegacyExtendsDefaults ? { extends: [...DEFAULT_PRESETS] } : { extends: [] },
      rules,
      errors,
    };
  }

  if (!isPlainObject(parsed.value)) {
    errors.push("configuration root must be a YAML/JSON object or list of rules");
    return empty;
  }

  const root = parsed.value;
  for (const key of Object.keys(root)) {
    if (!KNOWN_TOP_KEYS.has(key)) errors.push(`unknown config key "${key}"`);
  }

  if (root.version !== undefined && root.version !== 1) {
    errors.push(`unsupported config version "${String(root.version)}" (expected 1)`);
  }

  const patch: ParsedConfigLayer["configPatch"] = {};

  if (root.mode !== undefined) {
    if (root.mode === "enforce" || root.mode === "observe") patch.mode = root.mode;
    else errors.push(`mode must be "enforce" or "observe"`);
  }

  let hasExplicitExtends = false;
  if (root.extends !== undefined) {
    hasExplicitExtends = true;
    const ext = asStringArray(root.extends, "extends", errors);
    if (ext) patch.extends = ext;
  }

  if (root.paths !== undefined) {
    if (!isPlainObject(root.paths)) {
      errors.push("paths must be an object");
    } else {
      for (const k of Object.keys(root.paths)) {
        if (!KNOWN_PATH_KEYS.has(k)) errors.push(`unknown paths key "${k}"`);
      }
      const p: Partial<HarrietPathsConfig> = {};
      const src = asStringArray(root.paths.source, "paths.source", errors);
      if (src) p.source = src;
      const tests = asStringArray(root.paths.tests, "paths.tests", errors);
      if (tests) p.tests = tests;
      const specs = asStringArray(root.paths.specs, "paths.specs", errors);
      if (specs) p.specs = specs;
      const changelog = asStringArray(root.paths.changelog, "paths.changelog", errors);
      if (changelog) p.changelog = changelog;
      patch.paths = p;
    }
  }

  if (root.detection !== undefined) {
    if (!isPlainObject(root.detection)) {
      errors.push("detection must be an object");
    } else {
      for (const k of Object.keys(root.detection)) {
        if (!KNOWN_DETECTION_KEYS.has(k)) errors.push(`unknown detection key "${k}"`);
      }
      const d: Partial<HarrietDetectionConfig> = {};
      const locales = asStringArray(root.detection.locales, "detection.locales", errors);
      if (locales) {
        const bad = locales.filter((l) => !SUPPORTED_LOCALES.has(l as Locale));
        if (bad.length) errors.push(`unsupported locales: ${bad.join(", ")}`);
        else d.locales = locales as Locale[];
      }
      if (root.detection.substantiveDiffLines !== undefined) {
        if (typeof root.detection.substantiveDiffLines === "number" && root.detection.substantiveDiffLines > 0) {
          d.substantiveDiffLines = root.detection.substantiveDiffLines;
        } else {
          errors.push("detection.substantiveDiffLines must be a positive number");
        }
      }
      const cmds = asStringArray(root.detection.testCommands, "detection.testCommands", errors);
      if (cmds) {
        for (const pattern of cmds) {
          try {
            new RegExp(pattern, "i");
          } catch {
            errors.push(`invalid regex in detection.testCommands: "${pattern}"`);
          }
        }
        d.testCommands = cmds;
      }
      patch.detection = d;
    }
  }

  if (root.limits !== undefined) {
    if (!isPlainObject(root.limits)) {
      errors.push("limits must be an object");
    } else {
      for (const k of Object.keys(root.limits)) {
        if (!KNOWN_LIMIT_KEYS.has(k)) errors.push(`unknown limits key "${k}"`);
      }
      const l: Partial<HarrietLimitsConfig> = {};
      for (const k of KNOWN_LIMIT_KEYS) {
        const rawVal = root.limits[k];
        if (rawVal === undefined) continue;
        if (typeof rawVal !== "number" || !Number.isFinite(rawVal) || rawVal < 0 || (k !== "maxContinuations" && rawVal === 0)) {
          errors.push(`limits.${k} must be a valid positive number`);
        } else {
          (l as Record<string, number>)[k] = rawVal;
        }
      }
      patch.limits = l;
    }
  }

  if (root.storage !== undefined) {
    if (!isPlainObject(root.storage)) {
      errors.push("storage must be an object");
    } else {
      for (const k of Object.keys(root.storage)) {
        if (!KNOWN_STORAGE_KEYS.has(k)) errors.push(`unknown storage key "${k}"`);
      }
      const s: Partial<HarrietStorageConfig> = {};
      if (root.storage.stateDir !== undefined) {
        if (typeof root.storage.stateDir === "string") s.stateDir = root.storage.stateDir;
        else errors.push("storage.stateDir must be a string");
      }
      if (root.storage.cacheDir !== undefined) {
        if (typeof root.storage.cacheDir === "string") s.cacheDir = root.storage.cacheDir;
        else errors.push("storage.cacheDir must be a string");
      }
      patch.storage = s;
    }
  }

  const rules: Rule[] = [];
  if (root.rules !== undefined && root.rules !== null) {
    if (!Array.isArray(root.rules)) {
      errors.push("rules must be an array");
    } else {
      root.rules.forEach((item, idx) => {
        const r = normalizeRuleEntry(item, `#${idx + 1}`, errors);
        if (r) rules.push(r);
      });
    }
  }

  return {
    isLegacyArray: false,
    hasLegacyExtendsDefaults: parsed.hasLegacyExtendsDefaults,
    hasExplicitExtends,
    configPatch: patch,
    rules,
    errors,
  };
}

function isPartialOverride(rule: Rule): boolean {
  return Object.keys(rule.when).length === 0 && rule.then.action === "log_only" && (rule.enabled !== undefined || rule.allow_bypass_permissions !== undefined);
}

export function mergeRuleEntries(
  base: readonly Rule[],
  overrides: readonly Rule[],
  catalog: Map<string, Rule>,
  errors: string[],
): Rule[] {
  const merged = new Map<string, Rule>();
  for (const r of base) {
    merged.set(r.id, { ...r, when: { ...r.when }, then: { ...r.then } });
  }

  for (const rule of overrides) {
    if (rule.enabled === false) {
      merged.delete(rule.id);
      continue;
    }

    if (isPartialOverride(rule)) {
      const existing = merged.get(rule.id) ?? catalog.get(rule.id);
      if (!existing) {
        errors.push(`rule ${rule.id}: cannot patch or re-enable unknown rule without \`when\` and \`then\``);
        continue;
      }
      merged.set(rule.id, {
        ...existing,
        when: { ...existing.when },
        then: { ...existing.then },
        enabled: true,
        ...(rule.allow_bypass_permissions !== undefined
          ? { allow_bypass_permissions: rule.allow_bypass_permissions }
          : {}),
      });
      continue;
    }

    const existing = merged.get(rule.id);
    merged.set(rule.id, {
      ...(existing?.allow_bypass_permissions !== undefined ? { allow_bypass_permissions: existing.allow_bypass_permissions } : {}),
      ...rule,
      when: { ...rule.when },
      then: { ...rule.then },
    });
  }

  return [...merged.values()].filter((r) => r.enabled !== false);
}

function applyConfigPatch(target: HarrietConfig, patch: ParsedConfigLayer["configPatch"]): void {
  if (patch.mode !== undefined) target.mode = patch.mode;
  if (patch.extends !== undefined) target.extends = [...patch.extends];
  if (patch.paths) target.paths = { ...target.paths, ...patch.paths };
  if (patch.detection) target.detection = { ...target.detection, ...patch.detection };
  if (patch.limits) target.limits = { ...target.limits, ...patch.limits };
  if (patch.storage) target.storage = { ...target.storage, ...patch.storage };
}

export interface ResolvedHarrietConfig {
  config: HarrietConfig;
  rules: Rule[];
  errors: string[];
}

export function resolveHarrietConfig(layers: { globalSource?: string; projectSource?: string }): ResolvedHarrietConfig {
  const config = cloneConfig(DEFAULT_CONFIG);
  const errors: string[] = [];
  const catalog = allPresetCatalog();

  let activeExtends: string[] = [...DEFAULT_PRESETS];
  let globalLayer: ParsedConfigLayer | undefined;
  let projectLayer: ParsedConfigLayer | undefined;

  if (layers.globalSource !== undefined) {
    globalLayer = parseConfigLayer(layers.globalSource);
    errors.push(...globalLayer.errors);
    applyConfigPatch(config, globalLayer.configPatch);
    if (globalLayer.isLegacyArray) {
      activeExtends = globalLayer.hasLegacyExtendsDefaults ? [...DEFAULT_PRESETS] : [];
    } else if (globalLayer.hasExplicitExtends) {
      activeExtends = globalLayer.configPatch.extends ?? [];
    }
  }

  if (layers.projectSource !== undefined) {
    projectLayer = parseConfigLayer(layers.projectSource);
    errors.push(...projectLayer.errors);
    applyConfigPatch(config, projectLayer.configPatch);
    if (projectLayer.hasExplicitExtends && projectLayer.configPatch.extends) {
      activeExtends = projectLayer.configPatch.extends;
    }
  }

  config.extends = [...activeExtends];
  const presetResult = resolvePresetRules(activeExtends);
  errors.push(...presetResult.errors);

  let rules = presetResult.rules;
  if (globalLayer) {
    rules = mergeRuleEntries(rules, globalLayer.rules, catalog, errors);
  }
  if (projectLayer) {
    rules = mergeRuleEntries(rules, projectLayer.rules, catalog, errors);
  }

  config.rules = rules;
  return { config, rules, errors };
}
