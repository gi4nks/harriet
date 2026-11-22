#!/usr/bin/env node
import {
  existsSync as nodeExistsSync,
  mkdirSync as nodeMkdirSync,
  readFileSync as nodeReadFileSync,
  realpathSync,
  writeFileSync as nodeWriteFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { handleAntigravityEvent, serializeAntigravity, type AntigravityEvent, type AntigravityPayload } from "../adapters/antigravity.js";
import { handleClaudeCodeEvent, serializeClaudeCode, type ClaudeCodeEvent, type ClaudeCodePayload } from "../adapters/claude-code.js";
import { handleCodexEvent, serializeCodex, type CodexEvent, type CodexPayload } from "../adapters/codex.js";
import { resolveCacheDir, resolveStateDir } from "../config/paths.js";
import { DEFAULT_PRESETS, expandExtendsList } from "../config/presets.js";
import { loadHarrietConfig, type LoadedHarrietConfig } from "../config/rules.js";
import { DEFAULT_CONFIG, resolveHarrietConfig, type HarrietConfig } from "../config/schema.js";
import { cachePath, collectCachedFacts, invalidateFactsCache, warmFactsCache, type CacheIo } from "../core/facts-cache.js";
import { collectTurnFacts, type Io } from "../core/facts.js";
import { compileOpenState, defaultLedgerIo, ledgerFilePath, readRows, summarizeLedger, type LedgerIo, type LedgerRecord } from "../core/ledger.js";
import { lintRules, lintRulesText } from "../core/lint.js";
import { runTurn } from "../core/orchestrator.js";
import { evaluateTool, type HostId, type ToolFacts } from "../core/policy.js";
import type { FactInput } from "../core/triage.js";
import { createHostRuntime } from "../runtime/host-runtime.js";

export interface CliFsIo {
  existsSync: (p: string) => boolean;
  mkdirSync: (p: string, opts: { recursive: boolean }) => void;
  readFileSync: (p: string) => string;
  writeFileSync: (p: string, data: string) => void;
}

const defaultCliFsIo: CliFsIo = {
  existsSync: (p) => nodeExistsSync(p),
  mkdirSync: (p, opts) => nodeMkdirSync(p, opts),
  readFileSync: (p) => nodeReadFileSync(p, "utf8"),
  writeFileSync: (p, data) => nodeWriteFileSync(p, data),
};

export interface CliDeps {
  rulesText?: string;
  rulesLoader?: () => string;
  policyLoader?: (cwd?: string) => Partial<LoadedHarrietConfig> & Pick<LoadedHarrietConfig, "rules" | "errors" | "sources">;
  collect?: (payload: CodexPayload, event?: CodexEvent) => FactInput;
  now?: string;
  ledger?: { io: LedgerIo; path: string; now?: string };
  ledgerRows?: () => LedgerRecord[];
  fsIo?: CliFsIo;
  factsIo?: Io;
  cacheIo?: CacheIo;
  cacheRoot?: string;
  cwd?: string;
  observeOnly?: boolean;
  version?: string;
}

export interface CliResult {
  stdout: string;
  stderr?: string;
  exitCode: number;
}

const VALID_HOSTS = new Set<HostId>(["codex", "claude-code", "opencode", "pi", "antigravity"]);

function readPackageVersion(io: CliFsIo): string {
  try {
    const pkgUrl = new URL("../../package.json", import.meta.url);
    const raw = io.readFileSync(pkgUrl.pathname);
    const parsed = JSON.parse(raw) as { version?: string };
    return parsed.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function parseFlags(args: readonly string[]): { positionals: string[]; flags: Map<string, string | boolean> } {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
      } else {
        const key = token.slice(2);
        const next = args[i + 1];
        if (
          next !== undefined
          && !next.startsWith("-")
          && key !== "json"
          && key !== "force"
          && key !== "help"
          && key !== "version"
        ) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else if (token === "-h" || token === "-v") {
      flags.set(token === "-h" ? "help" : "version", true);
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function flagString(flags: Map<string, string | boolean>, name: string): string | undefined {
  const v = flags.get(name);
  return typeof v === "string" ? v : undefined;
}

function flagBool(flags: Map<string, string | boolean>, name: string): boolean {
  return flags.get(name) === true || flags.get(name) === "true";
}

function loadPolicy(deps: CliDeps, cwd?: string): LoadedHarrietConfig {
  if (deps.policyLoader) {
    const custom = deps.policyLoader(cwd);
    return {
      config: custom.config ?? { ...DEFAULT_CONFIG, rules: custom.rules },
      rules: custom.rules,
      errors: custom.errors,
      sources: custom.sources,
    };
  }
  const source = deps.rulesText ?? deps.rulesLoader?.();
  if (source !== undefined) {
    const resolved = resolveHarrietConfig({ globalSource: source });
    return { ...resolved, sources: ["injected policy"] };
  }
  return loadHarrietConfig({ cwd: cwd ?? deps.cwd });
}

function activeLedgerPath(deps: CliDeps, config?: HarrietConfig): string {
  if (deps.ledger?.path) return deps.ledger.path;
  return ledgerFilePath(resolveStateDir({ configured: config?.storage.stateDir }));
}

export interface CollectEventOptions {
  io?: Io;
  cacheIo?: CacheIo;
  ledgerPath?: string;
  cacheRoot?: string;
  config?: HarrietConfig;
}

export function collectForEvent(payload: CodexPayload, event?: CodexEvent, opts: CollectEventOptions = {}): FactInput {
  const session = payload.session_id ?? "default";
  const cfg = opts.config ?? DEFAULT_CONFIG;
  const origin = {
    cwd: payload.cwd,
    sessionId: payload.session_id,
    ledgerPath: opts.ledgerPath ?? ledgerFilePath(resolveStateDir({ configured: cfg.storage.stateDir })),
    paths: cfg.paths,
    locales: cfg.detection.locales,
    substantiveThreshold: cfg.detection.substantiveDiffLines,
    gitTimeoutMs: cfg.limits.gitTimeoutMs,
    io: opts.io,
  };
  const cacheDir = opts.cacheRoot ?? resolveCacheDir({ configured: cfg.storage.cacheDir });
  const cPath = cachePath(session, cacheDir);
  const isToolGate =
    event === "pre_bash"
    || event === "pre_edit"
    || (event === undefined && (payload.tool_name !== undefined || payload.tool_input !== undefined));

  if (isToolGate) {
    return collectTurnFacts({ ...origin, includeGit: false });
  }
  if (event === "stop" || payload.last_assistant_message !== undefined) {
    const live = collectTurnFacts({ ...origin, replyText: payload.last_assistant_message });
    warmFactsCache({
      facts: live,
      path: cPath,
      io: opts.cacheIo,
      ledgerPath: origin.ledgerPath,
      factsIo: opts.io,
    });
    return live;
  }
  return collectCachedFacts({
    ...origin,
    cachePath: cPath,
    cacheIo: opts.cacheIo,
    ttlMs: cfg.limits.factsCacheTtlMs,
  }).facts;
}

function helpText(): string {
  return [
    "Harriet — Deterministic policy guardrails for coding agents",
    "",
    "Usage:",
    "  harriet init [--host codex|claude-code|opencode|pi|antigravity] [--presets safety,verification] [--format yaml|json] [--dir <path>] [--force]",
    "  harriet on [--host codex|claude-code|antigravity] <event>",
    "  harriet eval [--tool <name> --cmd <str> | --path <str> | --arg <json> | --prompt <str>] [--event prompt|stop] [--cwd <dir>] [--json]",
    "  harriet doctor [--cwd <dir>] [--json]",
    "  harriet rules [--cwd <dir>] [--json]",
    "  harriet lint [path] [--cwd <dir>]",
    "  harriet log [--limit N] [--session ID] [--json]",
    "  harriet stats [--json]",
    "  harriet --help | --version",
    "",
  ].join("\n");
}

function runOn(args: string[], stdinText: string, deps: CliDeps): CliResult {
  const pass: CliResult = { stdout: "{}", exitCode: 0 };
  const { positionals, flags } = parseFlags(args);
  const host = (flagString(flags, "host") ?? "codex").toLowerCase();
  const event = positionals[0];
  if (!event) return pass;

  let rawPayload: Record<string, unknown>;
  try {
    rawPayload = stdinText.trim() ? (JSON.parse(stdinText) as Record<string, unknown>) : {};
  } catch {
    return { stdout: "{}", stderr: "harriet: malformed JSON on stdin (failing open)\n", exitCode: 0 };
  }

  const cwd = typeof rawPayload.cwd === "string"
    ? rawPayload.cwd
    : Array.isArray(rawPayload.workspacePaths) && typeof rawPayload.workspacePaths[0] === "string"
      ? rawPayload.workspacePaths[0]
      : deps.cwd;

  const policy = loadPolicy(deps, cwd);
  if (policy.errors.length > 0) {
    return {
      stdout: "{}",
      stderr: `harriet: invalid policy (${policy.errors.join("; ")}); failing open\n`,
      exitCode: 0,
    };
  }

  const observeOnly = deps.observeOnly ?? policy.config.mode === "observe";
  const hasTestOverrides = Boolean(deps.rulesText || deps.rulesLoader || deps.policyLoader || deps.collect);
  const noopLedgerIo: LedgerIo = {
    existsSync: () => false,
    mkdirSync: () => undefined,
    appendFileSync: () => undefined,
    readFileSync: () => "",
  };
  const noopCacheIo: CacheIo = {
    existsSync: () => false,
    mkdirSync: () => undefined,
    readFileSync: () => "",
    writeFileSync: () => undefined,
  };
  const ledgerPath = activeLedgerPath(deps, policy.config);
  const cacheDir = deps.cacheRoot ?? resolveCacheDir({ configured: policy.config.storage.cacheDir });
  const effectiveLedgerIo = deps.ledger?.io ?? (hasTestOverrides ? noopLedgerIo : defaultLedgerIo);
  const effectiveCacheIo = deps.cacheIo ?? (hasTestOverrides ? noopCacheIo : undefined);

  if (host === "claude-code" || host === "antigravity") {
    let diag: string | undefined;
    const runtime = createHostRuntime({
      config: policy.config,
      rules: policy.rules,
      ledgerIo: effectiveLedgerIo,
      ledgerPath,
      factsIo: deps.factsIo,
      cacheIo: effectiveCacheIo,
      cacheRoot: cacheDir,
      observeOnly,
      now: deps.now ? () => new Date(deps.now!) : undefined,
      onError: (msg) => {
        diag = `harriet: ${msg}\n`;
      },
    });
    if (host === "claude-code") {
      const decision = handleClaudeCodeEvent(event as ClaudeCodeEvent, rawPayload as ClaudeCodePayload, runtime);
      const serialized = serializeClaudeCode(decision, event as ClaudeCodeEvent);
      return { ...serialized, ...(diag ? { stderr: diag } : {}) };
    }
    const decision = handleAntigravityEvent(event as AntigravityEvent, rawPayload as AntigravityPayload, runtime);
    const serialized = serializeAntigravity(decision, event as AntigravityEvent);
    return { ...serialized, ...(diag ? { stderr: diag } : {}) };
  }

  // Codex default path
  const payload = rawPayload as CodexPayload;
  const session = payload.session_id ?? "default";
  const cPath = cachePath(session, cacheDir);
  const collect = deps.collect ?? ((p, ev) =>
    collectForEvent(p, ev, {
      io: deps.factsIo,
      cacheIo: effectiveCacheIo,
      ledgerPath,
      cacheRoot: cacheDir,
      config: policy.config,
    }));

  const openState = (sid: string): string | undefined => {
    const io = effectiveLedgerIo;
    if (!io.existsSync(ledgerPath)) return undefined;
    return compileOpenState(readRows(io, ledgerPath), { session: sid, limit: policy.config.limits.openStateMaxChars });
  };

  const out = handleCodexEvent(event as CodexEvent, payload, {
    rules: policy.rules,
    collect,
    now: deps.now,
    openState,
    ledger: deps.ledger ?? (hasTestOverrides ? undefined : { io: defaultLedgerIo, path: ledgerPath, now: deps.now }),
    cachePath: hasTestOverrides && !deps.cacheIo ? undefined : cPath,
    cacheIo: effectiveCacheIo,
    budgets: {
      maxContinuations: policy.config.limits.maxContinuations,
      nudgeBytes: policy.config.limits.nudgeBudgetBytes,
    },
    locales: policy.config.detection.locales,
    clarifyDeicticTokens: policy.config.limits.clarifyDeicticTokens,
    testCommandPatterns: policy.config.detection.testCommands,
    observeOnly,
  });

  if ((event === "post_bash" || event === "post_edit") && !deps.cacheIo && !hasTestOverrides) {
    invalidateFactsCache(cPath);
  }

  return serializeCodex(out, event as CodexEvent);
}

function runLint(args: string[], deps: CliDeps): CliResult {
  const { positionals, flags } = parseFlags(args);
  const fsIo = deps.fsIo ?? defaultCliFsIo;
  let report: { ok: boolean; issues: string[] };

  if (positionals.length > 0) {
    const file = positionals[0]!;
    try {
      report = lintRulesText(fsIo.readFileSync(file));
    } catch {
      return { stdout: JSON.stringify({ ok: false, issues: [`cannot read rules file: ${file}`] }), exitCode: 1 };
    }
  } else {
    const config = loadPolicy(deps, flagString(flags, "cwd"));
    const lintIssues = lintRules(config.rules);
    const issues = [...config.errors, ...lintIssues];
    report = { ok: issues.length === 0, issues };
  }
  return { stdout: JSON.stringify(report), exitCode: report.ok ? 0 : 1 };
}

function describeCondition(when: Record<string, unknown>): string {
  const parts = Object.entries(when).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return parts.length ? parts.join(" AND ") : "always";
}

function runRules(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  try {
    const config = loadPolicy(deps, flagString(flags, "cwd"));
    if (config.errors.length) return { stdout: `Invalid policy: ${config.errors.join("; ")}\n`, exitCode: 1 };

    if (flagBool(flags, "json")) {
      return {
        stdout: JSON.stringify({
          sources: config.sources,
          mode: config.config.mode,
          extends: config.config.extends,
          locales: config.config.detection.locales,
          rules: config.rules,
        }, null, 2) + "\n",
        exitCode: 0,
      };
    }

    const lines = [
      `Policy sources: ${config.sources.join(" -> ")}`,
      `Mode: ${config.config.mode} | Presets: ${config.config.extends.join(", ") || "none"} | Locales: ${config.config.detection.locales.join(", ")}`,
      `Active rules (${config.rules.length}):`,
      ...config.rules.map((rule) => `- ${rule.id} | when ${describeCondition(rule.when as Record<string, unknown>)} | then ${rule.then.action}`),
    ];
    return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
  } catch (error) {
    return { stdout: `Unable to load policy: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
  }
}

function runLog(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  try {
    const config = loadPolicy(deps, flagString(flags, "cwd")).config;
    const rows = (deps.ledgerRows ?? (() => {
      const path = activeLedgerPath(deps, config);
      const io = deps.ledger?.io ?? defaultLedgerIo;
      return readRows(io, path);
    }))();

    const sessionFilter = flagString(flags, "session");
    const limitRaw = Number(flagString(flags, "limit") ?? "15");
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 15;

    const filtered = rows
      .filter((row) => row.action !== "pass")
      .filter((row) => (sessionFilter ? row.session === sessionFilter : true))
      .slice(-limit);

    if (flagBool(flags, "json")) {
      return { stdout: JSON.stringify(filtered, null, 2) + "\n", exitCode: 0 };
    }
    if (!filtered.length) return { stdout: "No Harriet interventions recorded today.\n", exitCode: 0 };
    const lines = filtered.map((row) => {
      const time = row.ts.includes("T") ? row.ts.slice(11, 19) : row.ts;
      const target = row.tool ? ` ${row.tool}` : "";
      const rule = row.rule_id ? ` (${row.rule_id})` : "";
      const detail = row.signature ?? row.outcome;
      return `[${time}] ${row.host}/${row.event}${target} -> ${row.action}${rule}${detail ? `: ${detail}` : ""}`;
    });
    return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
  } catch (error) {
    return { stdout: `Unable to read Harriet ledger: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
  }
}

function runStats(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  try {
    const config = loadPolicy(deps, flagString(flags, "cwd")).config;
    const rows = (deps.ledgerRows ?? (() => {
      const path = activeLedgerPath(deps, config);
      const io = deps.ledger?.io ?? defaultLedgerIo;
      return readRows(io, path);
    }))();
    const summary = summarizeLedger(rows);
    if (flagBool(flags, "json")) {
      return { stdout: JSON.stringify(summary, null, 2) + "\n", exitCode: 0 };
    }
    const lines = [
      `Today's ledger summary: ${summary.total} events (${summary.passes} passes, ${summary.interventions} interventions, ${summary.bytesInjected} bytes injected)`,
      `By host: ${formatCounts(summary.byHost)}`,
      `By action: ${formatCounts(summary.byAction)}`,
      `Top rules: ${formatCounts(summary.byRule)}`,
    ];
    return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
  } catch (error) {
    return { stdout: `Unable to read Harriet ledger: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
  }
}

function formatCounts(map: Record<string, number>): string {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  return entries.length ? entries.map(([k, v]) => `${k}=${v}`).join(", ") : "none";
}

function runEval(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  const cwd = flagString(flags, "cwd") ?? deps.cwd;
  const loaded = loadPolicy(deps, cwd);
  if (loaded.errors.length > 0) {
    return { stdout: JSON.stringify({ ok: false, errors: loaded.errors }, null, 2) + "\n", exitCode: 1 };
  }

  const tool = flagString(flags, "tool");
  const cmd = flagString(flags, "cmd");
  const filePath = flagString(flags, "path");
  const rawArgJson = flagString(flags, "arg");
  const prompt = flagString(flags, "prompt");
  const asJson = flagBool(flags, "json");

  if (tool || cmd !== undefined || filePath !== undefined || rawArgJson !== undefined) {
    let parsedArgs: Record<string, unknown> = {};
    if (rawArgJson) {
      try {
        parsedArgs = JSON.parse(rawArgJson) as Record<string, unknown>;
      } catch {
        return { stdout: "Invalid JSON supplied to --arg\n", exitCode: 1 };
      }
    }
    if (cmd !== undefined) parsedArgs.command = cmd;
    if (filePath !== undefined) parsedArgs.path = filePath;

    const tf: ToolFacts = {
      tool: tool ?? (filePath !== undefined ? "Read" : "Bash"),
      args: parsedArgs,
      permission_mode: flagString(flags, "permission-mode"),
      sameFailureCount: flags.has("failures") ? Number(flagString(flags, "failures")) : undefined,
      editsSinceTest: flags.has("edits") ? Number(flagString(flags, "edits")) : undefined,
    };
    const actions = evaluateTool(tf, loaded.rules, { sessionId: "eval", turnId: 1 });
    const decision = actions.some((a) => a.kind === "gate_deny")
      ? "block"
      : actions.some((a) => a.kind === "gate_rewrite")
        ? "rewrite"
        : actions.length > 0
          ? "log"
          : "pass";

    if (asJson) {
      return {
        stdout: JSON.stringify({ kind: "tool", decision, tool: tf.tool, args: tf.args, actions }, null, 2) + "\n",
        exitCode: 0,
      };
    }
    const lines = [
      `Eval [tool=${tf.tool}] -> ${decision.toUpperCase()}`,
      ...(actions.length
        ? actions.map((a) => `- ${a.ruleId} (${a.kind}): ${a.reason ?? a.text ?? a.textRef ?? "matched"}`)
        : ["- no rules matched"]),
    ];
    return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
  }

  if (prompt === undefined && !flags.has("event")) {
    return { stdout: "Specify --tool/--cmd/--path or --prompt to evaluate.\n", exitCode: 1 };
  }

  const eventKind = (flagString(flags, "event") === "stop" ? "stop" : "prompt") as "prompt" | "stop";
  const facts: FactInput = cwd
    ? collectTurnFacts({
        cwd,
        prompt: prompt ?? "",
        replyText: flagString(flags, "reply") ?? (eventKind === "stop" ? prompt : undefined),
        paths: loaded.config.paths,
        locales: loaded.config.detection.locales,
        substantiveThreshold: loaded.config.detection.substantiveDiffLines,
        gitTimeoutMs: loaded.config.limits.gitTimeoutMs,
        io: deps.factsIo,
      })
    : {};

  const out = runTurn(
    { event: eventKind, prompt: prompt ?? "", host: "codex", session: "eval", turnId: 1, facts },
    {
      rules: loaded.rules,
      locales: loaded.config.detection.locales,
      clarifyDeicticTokens: loaded.config.limits.clarifyDeicticTokens,
      budgets: {
        maxContinuations: loaded.config.limits.maxContinuations,
        nudgeBytes: loaded.config.limits.nudgeBudgetBytes,
      },
      observeOnly: loaded.config.mode === "observe",
    },
  );

  if (asJson) {
    return { stdout: JSON.stringify({ kind: eventKind, band: out.band, actions: out.observedActions }, null, 2) + "\n", exitCode: 0 };
  }
  const lines = [
    `Eval [${eventKind}] -> band=${out.band} (${out.observedActions.length} matched)`,
    ...(out.observedActions.length
      ? out.observedActions.map((a) => `- ${a.ruleId} (${a.kind}): ${a.reason ?? a.text ?? a.textRef ?? "matched"}`)
      : ["- no rules matched"]),
  ];
  return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
}

function hostSnippet(host: HostId): string {
  switch (host) {
    case "claude-code":
      return `Add hooks in .claude/settings.json using: harriet on --host claude-code <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop> (see docs/examples/claude-code-hooks.json)`;
    case "codex":
      return `Merge docs/examples/codex-hooks.json into ~/.codex/hooks.json`;
    case "antigravity":
      return `Register hooks using: harriet on --host antigravity <SessionStart|UserPromptSubmit|PreToolUse|PostToolUse|Stop> (see docs/examples/antigravity-hooks.json)`;
    case "opencode":
      return `Import createOpenCodePlugin from "harriet/adapters/opencode" in your OpenCode plugin (see docs/examples/opencode-plugin.ts)`;
    case "pi":
      return `Import createPiExtension from "harriet/adapters/pi" in your Pi extension (see docs/examples/pi-extension.ts)`;
  }
}

function runInit(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  const fsIo = deps.fsIo ?? defaultCliFsIo;
  const host = (flagString(flags, "host") ?? "claude-code").toLowerCase() as HostId;
  if (!VALID_HOSTS.has(host)) {
    return { stdout: `Unsupported host "${host}". Expected one of: ${[...VALID_HOSTS].join(", ")}\n`, exitCode: 1 };
  }

  const format = (flagString(flags, "format") ?? "yaml").toLowerCase();
  if (format !== "yaml" && format !== "json") {
    return { stdout: `Unsupported format "${format}". Expected "yaml" or "json".\n`, exitCode: 1 };
  }

  const rawPresets = flagString(flags, "presets");
  const presets = rawPresets
    ? rawPresets.split(",").map((s) => s.trim()).filter(Boolean)
    : [...DEFAULT_PRESETS];
  const expanded = expandExtendsList(presets);
  if (expanded.errors.length > 0) {
    return { stdout: `Invalid presets: ${expanded.errors.join("; ")}\n`, exitCode: 1 };
  }

  const dir = flagString(flags, "dir") ?? deps.cwd ?? process.cwd();
  const targetFile = join(dir, format === "json" ? ".harriet.json" : ".harriet.yaml");
  if (fsIo.existsSync(targetFile) && !flagBool(flags, "force")) {
    return { stdout: `Config already exists at ${targetFile}. Re-run with --force to overwrite.\n`, exitCode: 1 };
  }

  const content = format === "json"
    ? JSON.stringify({
        version: 1,
        mode: "enforce",
        extends: presets.map((p) => (p.startsWith("preset:") ? p : `preset:${p}`)),
        paths: DEFAULT_CONFIG.paths,
        detection: {
          locales: ["en"],
          substantiveDiffLines: DEFAULT_CONFIG.detection.substantiveDiffLines,
        },
        rules: [],
      }, null, 2) + "\n"
    : [
        "version: 1",
        "mode: enforce",
        "extends:",
        ...presets.map((p) => `  - ${p.startsWith("preset:") ? p : `preset:${p}`}`),
        "detection:",
        '  locales: ["en"]',
        "rules: []",
        "",
      ].join("\n");

  const parent = dirname(targetFile);
  if (!fsIo.existsSync(parent)) fsIo.mkdirSync(parent, { recursive: true });
  fsIo.writeFileSync(targetFile, content);

  return {
    stdout: [
      `Created ${targetFile} (presets: ${presets.join(", ")})`,
      `Next step (${host}): ${hostSnippet(host)}`,
      `Verify with: harriet doctor`,
      "",
    ].join("\n"),
    exitCode: 0,
  };
}

function runDoctor(args: string[], deps: CliDeps): CliResult {
  const { flags } = parseFlags(args);
  const cwd = flagString(flags, "cwd") ?? deps.cwd ?? process.cwd();
  const loaded = loadPolicy(deps, cwd);
  const lintIssues = lintRules(loaded.rules);
  const issues = [...loaded.errors, ...lintIssues];
  const stateDir = resolveStateDir({ configured: loaded.config.storage.stateDir });
  const cacheDir = resolveCacheDir({ configured: loaded.config.storage.cacheDir });
  const healthy = issues.length === 0;

  if (flagBool(flags, "json")) {
    return {
      stdout: JSON.stringify({
        ok: healthy,
        node: process.version,
        cwd,
        sources: loaded.sources,
        mode: loaded.config.mode,
        extends: loaded.config.extends,
        locales: loaded.config.detection.locales,
        activeRules: loaded.rules.length,
        stateDir,
        cacheDir,
        issues,
      }, null, 2) + "\n",
      exitCode: healthy ? 0 : 1,
    };
  }

  const lines = [
    `Harriet Doctor — ${healthy ? "OK" : "ISSUES FOUND"}`,
    `Node: ${process.version}`,
    `Working directory: ${cwd}`,
    `Policy sources: ${loaded.sources.join(" -> ")}`,
    `Mode: ${loaded.config.mode} | Presets: ${loaded.config.extends.join(", ") || "none"} | Locales: ${loaded.config.detection.locales.join(", ")}`,
    `Active rules: ${loaded.rules.length}`,
    `State dir: ${stateDir}`,
    `Cache dir: ${cacheDir}`,
    ...(issues.length ? ["Issues:", ...issues.map((i) => `- ${i}`)] : ["Issues: none"]),
  ];
  return { stdout: `${lines.join("\n")}\n`, exitCode: healthy ? 0 : 1 };
}

export function runCli(argv: string[], stdinText: string, deps: CliDeps = {}): CliResult {
  const pass: CliResult = { stdout: "{}", exitCode: 0 };
  const fsIo = deps.fsIo ?? defaultCliFsIo;
  const cmd = argv[0];

  try {
    if (cmd === "--help" || cmd === "-h" || cmd === "help") {
      return { stdout: helpText(), exitCode: 0 };
    }
    if (cmd === "--version" || cmd === "-v" || cmd === "version") {
      return { stdout: `${deps.version ?? readPackageVersion(fsIo)}\n`, exitCode: 0 };
    }
    if (cmd === "lint") return runLint(argv.slice(1), deps);
    if (cmd === "rules") return runRules(argv.slice(1), deps);
    if (cmd === "log" || cmd === "status") return runLog(argv.slice(1), deps);
    if (cmd === "stats") return runStats(argv.slice(1), deps);
    if (cmd === "eval") return runEval(argv.slice(1), deps);
    if (cmd === "init") return runInit(argv.slice(1), deps);
    if (cmd === "doctor") return runDoctor(argv.slice(1), deps);
    if (cmd === "on") return runOn(argv.slice(1), stdinText, deps);
    return pass;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { stdout: "{}", stderr: `harriet: unexpected error (${msg}); failing open\n`, exitCode: 0 };
  }
}

export function readStdinForCommand(
  argv: string[],
  readStdin: () => string = () => nodeReadFileSync(0, "utf8"),
): string {
  if (argv[0] !== "on") return "";
  try {
    return readStdin();
  } catch {
    return "";
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const stdin = readStdinForCommand(args);
  const observeOnly = process.env.HARRIET_MODE === "observe";
  const result = runCli(args, stdin, {
    observeOnly,
  });
  if (result.stderr) process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exit(result.exitCode);
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return pathToFileURL(entry).href === import.meta.url;
  }
}

if (isMain()) {
  main();
}
