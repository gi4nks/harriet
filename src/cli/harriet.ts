#!/usr/bin/env node
import process from "process";
import { readFileSync, existsSync, realpathSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";
import { homedir } from "os";
import { handleCodexEvent, serializeCodex, type CodexEvent, type CodexPayload } from "../adapters/codex.js";
import { collectTurnFacts } from "../core/facts.js";
import { collectCachedFacts, warmFactsCache, cachePath } from "../core/facts-cache.js";
import { lintRulesText } from "../core/lint.js";
import { DEFAULT_RULES_SOURCE } from "../core/defaults.js";
import { compileOpenState, defaultLedgerIo, ledgerFilePath, readRows } from "../core/ledger.js";
import type { FactInput } from "../core/triage.js";
import type { LedgerIo } from "../core/ledger.js";

export interface CliDeps {
  rulesText?: string;
  rulesLoader?: () => string;
  collect?: (payload: CodexPayload) => FactInput;
  now?: string;
  ledger?: { io: LedgerIo; path: string; now?: string };
  observeOnly?: boolean;
}

function scratchPath(_sessionId: string | undefined): string {
  // The ledger is date-sharded; session IDs remain a field used for isolation.
  return ledgerFilePath(join(homedir(), ".harriet", "ledger"));
}

const defaultCollect = (payload: CodexPayload): FactInput =>
  collectTurnFacts({
    cwd: payload.cwd,
    sessionId: payload.session_id,
    ledgerPath: scratchPath(payload.session_id),
  });

export function runCli(argv: string[], stdinText: string, deps: CliDeps): { stdout: string; exitCode: number } {
  const pass = { stdout: "{}", exitCode: 0 };
  try {
    if (argv[0] === "lint") return runLint(argv, deps);
    if (argv[0] !== "on") return pass;
    let payload: CodexPayload;
    try {
      payload = stdinText.trim() ? (JSON.parse(stdinText) as CodexPayload) : {};
    } catch {
      return pass;
    }
    const rulesText = deps.rulesText ?? deps.rulesLoader?.() ?? "";
    const collect = deps.collect ?? collectForEvent;
    const openState = (session: string): string | undefined => {
      const path = deps.ledger?.path ?? scratchPath(session);
      const io = deps.ledger?.io ?? defaultLedgerIo;
      if (!io.existsSync(path)) return undefined;
      return compileOpenState(readRows(io, path), { session, limit: 2500 });
    };
    const out = handleCodexEvent(argv[1] as CodexEvent, payload, {
      rulesSource: rulesText,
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

function collectForEvent(payload: CodexPayload): FactInput {
  const session = payload.session_id ?? "default";
  const origin = { cwd: payload.cwd, sessionId: payload.session_id, ledgerPath: scratchPath(payload.session_id) };
  const isToolGate = payload.tool_name !== undefined || payload.tool_input !== undefined;
  if (isToolGate) {
    const live = collectTurnFacts(origin);
    warmFactsCache({ facts: live, path: cachePath(session) });
    return live;
  }
  if (payload.last_assistant_message !== undefined) {
    return collectTurnFacts({ ...origin, replyText: payload.last_assistant_message });
  }
  return collectCachedFacts({ ...origin, cachePath: cachePath(session) }).facts;
}

function runLint(argv: string[], deps: CliDeps): { stdout: string; exitCode: number } {
  let source: string;
  if (argv.length > 1) {
    const file = argv[1] as string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      return { stdout: JSON.stringify({ ok: false, issues: [`cannot read rules file: ${file}`] }), exitCode: 1 };
    }
  } else {
    source = deps.rulesText ?? deps.rulesLoader?.() ?? "";
  }
  const report = lintRulesText(source);
  return { stdout: JSON.stringify(report), exitCode: report.ok ? 0 : 1 };
}

function loadRules(): string {
  const candidates = [join(homedir(), ".harriet", "rules.yaml"), join(process.cwd(), "rules.yaml")];
  for (const p of candidates) {
    if (existsSync(p)) return readFileSync(p, "utf8");
  }
  return DEFAULT_RULES_SOURCE;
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
    rulesLoader: loadRules,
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
