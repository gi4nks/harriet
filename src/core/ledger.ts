import {
  appendFileSync as nodeAppendFileSync,
  existsSync as nodeExistsSync,
  mkdirSync as nodeMkdirSync,
  readFileSync as nodeReadFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { resolveStateDir } from "../config/paths.js";
import type { TurnFacts } from "./triage.js";

export interface LedgerRecord {
  ts: string;
  host: string;
  session: string;
  event: string;
  rule_id?: string;
  band: string;
  action: string;
  bytes_injected: number;
  outcome?: string;
  signature?: string;
  tool?: string;
}

export interface LedgerIo {
  existsSync: (p: string) => boolean;
  mkdirSync: (p: string, opts: { recursive: boolean }) => void;
  appendFileSync: (p: string, data: string) => void;
  readFileSync: (p: string) => string;
}

export const defaultLedgerIo: LedgerIo = {
  existsSync: (p) => nodeExistsSync(p),
  mkdirSync: (p, opts) => nodeMkdirSync(p, opts),
  appendFileSync: (p, data) => nodeAppendFileSync(p, data),
  readFileSync: (p) => nodeReadFileSync(p, "utf8"),
};

export function ledgerFilePath(baseDir: string = resolveStateDir(), date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return join(baseDir, `${y}-${m}-${d}.jsonl`);
}

function isRecord(v: unknown): v is LedgerRecord {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Partial<LedgerRecord>;
  return typeof r.ts === "string" && typeof r.session === "string" && typeof r.event === "string";
}

export function appendRow(io: LedgerIo, path: string, record: LedgerRecord): void {
  const dir = dirname(path);
  if (!io.existsSync(dir)) io.mkdirSync(dir, { recursive: true });
  io.appendFileSync(path, JSON.stringify(record) + "\n");
}

export function readRows(io: LedgerIo, path: string): LedgerRecord[] {
  if (!io.existsSync(path)) return [];
  const out: LedgerRecord[] = [];
  for (const line of io.readFileSync(path).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (isRecord(parsed)) out.push(parsed);
  }
  return out;
}

export function computeOutcome(stopRow: LedgerRecord, nextFacts: TurnFacts): "useful" | "noise" | null {
  if (stopRow.action !== "stop_veto") return null;
  const rule = (stopRow.rule_id ?? "").toLowerCase();
  if (rule.includes("spec")) {
    const met = nextFacts.specTouched === true || nextFacts.srcChangedWithoutSpec === false;
    return met ? "useful" : "noise";
  }
  return null;
}

export interface ToolResultRecord {
  session: string;
  host: string;
  tool: string;
  ok: boolean;
  signature?: string;
  now?: string;
}

export function recordToolResult(io: LedgerIo, path: string, r: ToolResultRecord): LedgerRecord {
  const row: LedgerRecord = {
    ts: r.now ?? new Date().toISOString(),
    host: r.host,
    session: r.session,
    event: r.ok ? "tool_result" : "failure",
    band: "PASS",
    action: r.ok ? "tool_result" : "failure",
    bytes_injected: 0,
    tool: r.tool,
    signature: r.ok ? undefined : r.signature,
    outcome: r.ok ? r.signature : undefined,
  };
  appendRow(io, path, row);
  return row;
}

export interface ClosureOptions {
  session: string;
  nextFacts: TurnFacts;
  now: string;
  classify?: (stopRow: LedgerRecord, nextFacts: TurnFacts) => "useful" | "noise" | null;
}

export function getOutcomeClosure(io: LedgerIo, path: string, opts: ClosureOptions): LedgerRecord[] {
  const classifier = opts.classify ?? computeOutcome;
  const rows = readRows(io, path);
  const resolved = new Set(
    rows.filter((r) => r.session === opts.session && r.outcome !== undefined && r.rule_id).map((r) => r.rule_id as string),
  );
  const emitted: LedgerRecord[] = [];
  const pending = new Set<string>();
  for (const r of rows) {
    if (r.session !== opts.session) continue;
    if (r.action !== "stop_veto" || !r.rule_id) continue;
    if (resolved.has(r.rule_id) || pending.has(r.rule_id)) continue;
    const outcome = classifier(r, opts.nextFacts);
    if (outcome === null) continue;
    pending.add(r.rule_id);
    emitted.push({ ...r, ts: opts.now, outcome });
  }
  return emitted;
}

export function owedFromLedger(rows: LedgerRecord[], session: string): string[] {
  const owed = new Set<string>();
  for (const r of rows) {
    if (r.session !== session) continue;
    if (r.action === "stop_veto" && r.rule_id) {
      owed.add(r.rule_id);
    }
  }
  return [...owed];
}

export interface OpenStateOptions {
  session: string;
  limit?: number;
}

export function compileOpenState(rows: LedgerRecord[], opts: OpenStateOptions): string {
  const limit = opts.limit ?? 2500;
  const sessionRows = rows.filter((r) => r.session === opts.session);
  const pendingSpecs = sessionRows.filter((r) => r.action === "stop_veto" && /spec/i.test(r.rule_id ?? ""));
  const failed = sessionRows.filter((r) => r.event === "failure");
  const filesInFlight = new Set<string>();
  for (const r of sessionRows) {
    if (r.event === "tool_result" && r.tool) {
      if (/\.(ts|tsx|js|md|py|go|rs)$/.test(r.tool) || r.tool.includes("/")) filesInFlight.add(r.tool);
    }
  }
  const tasks: string[] = [];
  if (pendingSpecs.length) tasks.push(`active task: ${pendingSpecs[pendingSpecs.length - 1]!.rule_id} update pending`);
  if (failed.length) tasks.push(`owed: ${failed.length} failure${failed.length > 1 ? "s" : ""} unresolved (signature: ${failed[failed.length - 1]!.signature ?? "unknown"})`);
  if (filesInFlight.size) tasks.push(`files in flight: ${[...filesInFlight].slice(0, 3).join(", ")}`);

  const summary = tasks.length ? tasks.join(" · ") : "no open obligations";
  if (summary.length <= limit) return summary;
  return summary.slice(0, limit).trimEnd() + "…";
}

export interface LedgerSummary {
  total: number;
  passes: number;
  interventions: number;
  bytesInjected: number;
  byHost: Record<string, number>;
  byAction: Record<string, number>;
  byRule: Record<string, number>;
}

export function summarizeLedger(rows: readonly LedgerRecord[]): LedgerSummary {
  const byHost: Record<string, number> = {};
  const byAction: Record<string, number> = {};
  const byRule: Record<string, number> = {};
  let passes = 0;
  let interventions = 0;
  let bytesInjected = 0;

  for (const row of rows) {
    byHost[row.host] = (byHost[row.host] ?? 0) + 1;
    byAction[row.action] = (byAction[row.action] ?? 0) + 1;
    bytesInjected += row.bytes_injected ?? 0;
    if (row.action === "pass") {
      passes++;
    } else {
      interventions++;
      if (row.rule_id) byRule[row.rule_id] = (byRule[row.rule_id] ?? 0) + 1;
    }
  }

  return {
    total: rows.length,
    passes,
    interventions,
    bytesInjected,
    byHost,
    byAction,
    byRule,
  };
}
