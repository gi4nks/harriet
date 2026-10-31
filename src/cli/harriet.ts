#!/usr/bin/env node
import process from "process";
import { readFileSync, realpathSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";
import { homedir } from "os";
import { handleCodexEvent, serializeCodex, type CodexEvent, type CodexPayload } from "../adapters/codex.js";
import { loadRuleConfig, type LoadedRuleConfig } from "../config/rules.js";
import { collectTurnFacts, type Io } from "../core/facts.js";
import { collectCachedFacts, warmFactsCache, cachePath, type CacheIo } from "../core/facts-cache.js";
import { lintRules, lintRulesText } from "../core/lint.js";
import { compileOpenState, defaultLedgerIo, ledgerFilePath, readRows, type LedgerRecord } from "../core/ledger.js";
import type { FactInput } from "../core/triage.js";
import type { LedgerIo } from "../core/ledger.js";
import { resolveRuleSource } from "../core/rule-source.js";

export interface CliDeps {
  rulesText?: string;
  rulesLoader?: () => string;
  policyLoader?: (cwd?: string) => LoadedRuleConfig;
  collect?: (payload: CodexPayload, event?: CodexEvent) => FactInput;
  now?: string;
  ledger?: { io: LedgerIo; path: string; now?: string };
  ledgerRows?: () => LedgerRecord[];
  observeOnly?: boolean;
}

function scratchPath(_sessionId: string | undefined): string {
  // The ledger is date-sharded; session IDs remain a field used for isolation.
  return ledgerFilePath(join(homedir(), ".harriet", "ledger"));
}

export function runCli(argv: string[], stdinText: string, deps: CliDeps): { stdout: string; exitCode: number } {
  const pass = { stdout: "{}", exitCode: 0 };
  try {
    if (argv[0] === "lint") return runLint(argv, deps);
    if (argv[0] === "rules") return runRules(deps);
    if (argv[0] === "log" || argv[0] === "status") return runLog(deps);
    if (argv[0] !== "on") return pass;
    let payload: CodexPayload;
    try {
      payload = stdinText.trim() ? (JSON.parse(stdinText) as CodexPayload) : {};
    } catch {
      return pass;
    }
    const policy = loadPolicy(deps, payload.cwd);
    if (policy.errors.length) throw new Error(policy.errors.join("; "));
    const collect = deps.collect ?? collectForEvent;
    const openState = (session: string): string | undefined => {
      const path = deps.ledger?.path ?? scratchPath(session);
      const io = deps.ledger?.io ?? defaultLedgerIo;
      if (!io.existsSync(path)) return undefined;
      return compileOpenState(readRows(io, path), { session, limit: 2500 });
    };
    const out = handleCodexEvent(argv[1] as CodexEvent, payload, {
      rules: policy.rules,
      collect,
      now: deps.now,
      openState,
      ledger: deps.ledger,
      observeOnly: deps.observeOnly,
    });
    return serializeCodex(out, argv[1] as CodexEvent);
  } catch {
    return pass;
  }
}

export interface CollectEventOptions {
  io?: Io;
  cacheIo?: CacheIo;
  ledgerPath?: string;
  cacheRoot?: string;
}

export function collectForEvent(payload: CodexPayload, event?: CodexEvent, opts: CollectEventOptions = {}): FactInput {
  const session = payload.session_id ?? "default";
  const origin = {
    cwd: payload.cwd,
    sessionId: payload.session_id,
    ledgerPath: opts.ledgerPath ?? scratchPath(payload.session_id),
    io: opts.io,
  };
  const cPath = cachePath(session, opts.cacheRoot);
  const isToolGate =
    event === "pre_bash"
    || event === "pre_edit"
    || (event === undefined && (payload.tool_name !== undefined || payload.tool_input !== undefined));
  if (isToolGate) {
    return collectTurnFacts({ ...origin, includeGit: false });
  }
  if (event === "stop" || payload.last_assistant_message !== undefined) {
    const live = collectTurnFacts({ ...origin, replyText: payload.last_assistant_message });
    warmFactsCache({ facts: live, path: cPath, io: opts.cacheIo });
    return live;
  }
  return collectCachedFacts({ ...origin, cachePath: cPath, cacheIo: opts.cacheIo }).facts;
}

function runLint(argv: string[], deps: CliDeps): { stdout: string; exitCode: number } {
  let report: { ok: boolean; issues: string[] };
  if (argv.length > 1) {
    const file = argv[1] as string;
    try {
      report = lintRulesText(readFileSync(file, "utf8"));
    } catch {
      return { stdout: JSON.stringify({ ok: false, issues: [`cannot read rules file: ${file}`] }), exitCode: 1 };
    }
  } else {
    const config = loadPolicy(deps);
    const lintIssues = lintRules(config.rules);
    report = { ok: config.errors.length === 0 && lintIssues.length === 0, issues: [...config.errors, ...lintIssues] };
  }
  return { stdout: JSON.stringify(report), exitCode: report.ok ? 0 : 1 };
}

function loadPolicy(deps: CliDeps, cwd?: string): LoadedRuleConfig {
  if (deps.policyLoader) return deps.policyLoader(cwd);
  const source = deps.rulesText ?? deps.rulesLoader?.();
  if (source !== undefined) return { ...resolveRuleSource(source), sources: ["injected policy"] };
  return loadRuleConfig({ cwd });
}

function describeCondition(when: Record<string, unknown>): string {
  const parts = Object.entries(when).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return parts.length ? parts.join(" AND ") : "always";
}

function runRules(deps: CliDeps): { stdout: string; exitCode: number } {
  try {
    const config = loadPolicy(deps);
    if (config.errors.length) return { stdout: `Invalid policy: ${config.errors.join("; ")}\n`, exitCode: 1 };
    const lines = [
      `Policy sources: ${config.sources.join(" -> ")}`,
      `Active rules (${config.rules.length}):`,
      ...config.rules.map((rule) => `- ${rule.id} | when ${describeCondition(rule.when as Record<string, unknown>)} | then ${rule.then.action}`),
    ];
    return { stdout: `${lines.join("\n")}\n`, exitCode: 0 };
  } catch (error) {
    return { stdout: `Unable to load policy: ${error instanceof Error ? error.message : String(error)}\n`, exitCode: 1 };
  }
}

function runLog(deps: CliDeps): { stdout: string; exitCode: number } {
  try {
    const rows = (deps.ledgerRows ?? (() => {
      const path = deps.ledger?.path ?? scratchPath(undefined);
      const io = deps.ledger?.io ?? defaultLedgerIo;
      return readRows(io, path);
    }))();
    const interventions = rows.filter((row) => row.action !== "pass").slice(-15);
    if (!interventions.length) return { stdout: "No Harriet interventions recorded today.\n", exitCode: 0 };
    const lines = interventions.map((row) => {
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

function main(): void {
  let stdin = "";
  try {
    stdin = readFileSync(0, "utf8");
  } catch {
    stdin = "";
  }
  const observeOnly = process.env.HARRIET_MODE === "observe";
  const { stdout, exitCode } = runCli(process.argv.slice(2), stdin, {
    policyLoader: (cwd) => loadRuleConfig({ cwd }),
    ledgerRows: () => readRows(defaultLedgerIo, scratchPath(undefined)),
    observeOnly,
    ledger: { io: defaultLedgerIo, path: scratchPath(undefined) },
  });
  process.stdout.write(stdout);
  process.exit(exitCode);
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
