import { execSync as nodeExecSync } from "node:child_process";
import { existsSync as nodeExistsSync, readFileSync as nodeReadFileSync } from "node:fs";
import { join } from "node:path";
import type { FactInput, LedgerRow, Locale } from "./triage.js";

export interface Io {
  execSync: (cmd: string, opts?: { cwd?: string; timeout?: number }) => string | Buffer;
  existsSync: (p: string) => boolean;
  readFileSync: (p: string) => string;
}

export const defaultIo: Io = {
  execSync: (cmd, opts) => nodeExecSync(cmd, opts),
  existsSync: (p) => nodeExistsSync(p),
  readFileSync: (p) => nodeReadFileSync(p, "utf8"),
};

export interface FactPathsConfig {
  source?: readonly string[];
  tests?: readonly string[];
  specs?: readonly string[];
  changelog?: readonly string[];
}

export interface CollectorInput {
  prompt?: string;
  history?: string[];
  ledgerPath?: string;
  sessionId?: string;
  specGlob?: string;
  paths?: FactPathsConfig;
  locales?: readonly Locale[];
  replyText?: string;
  substantiveThreshold?: number;
  gitTimeoutMs?: number;
  includeGit?: boolean;
  cwd?: string;
  io?: Io;
}

export interface PorcelainEntry {
  status: string;
  path: string;
}

export const DEFAULT_SOURCE_GLOBS: readonly string[] = ["src/**", "packages/**/src/**"];
export const DEFAULT_SPEC_GLOBS: readonly string[] = ["docs/specs/**"];
export const DEFAULT_TEST_GLOBS: readonly string[] = ["test/**", "tests/**", "**/*.test.*", "**/*.spec.*"];
export const DEFAULT_CHANGELOG_GLOBS: readonly string[] = ["CHANGELOG.md", "docs/changelog/**"];
const DEFAULT_THRESHOLD = 20;
const DEFAULT_GIT_TIMEOUT_MS = 1000;

function matchesAnyGlob(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchGlob(path, pattern));
}

function specRootDir(specGlob: string): string {
  const segments = specGlob.split("/").filter(Boolean);
  const fixed: string[] = [];
  for (const seg of segments) {
    if (/[*?]/.test(seg)) break;
    fixed.push(seg);
  }
  return fixed.length > 0 ? fixed.join("/") : "docs/specs";
}

export function parsePorcelainZ(out: string): PorcelainEntry[] {
  const tokens = out.split("\0");
  const entries: PorcelainEntry[] = [];
  for (const tok of tokens) {
    if (tok.length >= 4 && tok[2] === " ") {
      entries.push({ status: tok.slice(0, 2), path: tok.slice(3) });
    }
  }
  return entries;
}

export function parseNumstat(out: string): number {
  let total = 0;
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const [added, deleted] = line.split("\t");
    const a = Number(added);
    const d = Number(deleted);
    if (Number.isFinite(a)) total += a;
    if (Number.isFinite(d)) total += d;
  }
  return total;
}

function matchSegment(segment: string, pattern: string): boolean {
  const re = new RegExp(
    "^" +
      pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, "[^/]") +
      "$",
  );
  return re.test(segment);
}

function matchSegments(pathSegs: string[], pi: number, globSegs: string[], gi: number): boolean {
  while (gi < globSegs.length) {
    const seg = globSegs[gi]!;
    if (seg === "**") {
      for (let k = pi; k <= pathSegs.length; k++) {
        if (matchSegments(pathSegs, k, globSegs, gi + 1)) return true;
      }
      return false;
    }
    if (pi >= pathSegs.length) return false;
    if (!matchSegment(pathSegs[pi]!, seg)) return false;
    pi++;
    gi++;
  }
  return pi === pathSegs.length;
}

export function matchGlob(path: string, pattern: string): boolean {
  return matchSegments(path.split("/"), 0, pattern.split("/"), 0);
}

function readHistory(io: Io, ledgerPath: string | undefined, sessionId: string | undefined): LedgerRow[] {
  if (!ledgerPath || !io.existsSync(ledgerPath)) return [];
  let raw = "";
  try {
    raw = io.readFileSync(ledgerPath);
  } catch {
    return [];
  }
  const rows: LedgerRow[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || !("event" in parsed)) continue;
    const row = parsed as LedgerRow;
    if (sessionId !== undefined && row.session !== sessionId) continue;
    rows.push(row);
  }
  return rows;
}

function trailingSameFailures(history: LedgerRow[]): number {
  const outcomes = history.filter(
    (r) => r.event === "failure" || r.event === "tool_result" || (r.event === "test_run" && r.outcome === "pass"),
  );
  if (outcomes.length === 0) return 0;
  const last = outcomes[outcomes.length - 1]!;
  if (last.event !== "failure") return 0;
  let count = 0;
  for (let i = outcomes.length - 1; i >= 0; i--) {
    const row = outcomes[i]!;
    if (row.event === "failure" && row.signature === last.signature) count++;
    else break;
  }
  return count;
}

function editsSinceTest(history: LedgerRow[]): number {
  let lastTest = -1;
  history.forEach((r, i) => {
    if (r.event === "test_run" && r.outcome === "pass") lastTest = i;
  });
  const isEdit = (r: LedgerRow): boolean =>
    r.event === "tool_result" && (r.tool === "edit" || r.tool === "write");
  return history.slice(lastTest + 1).filter(isEdit).length;
}

export type CollectedFacts = FactInput & { sessionHistory: LedgerRow[] };

export function collectTurnFacts(input: CollectorInput): CollectedFacts {
  const io = input.io ?? defaultIo;
  const sourceGlobs = input.paths?.source ?? DEFAULT_SOURCE_GLOBS;
  const testGlobs = input.paths?.tests ?? DEFAULT_TEST_GLOBS;
  const specGlobs = input.specGlob ? [input.specGlob] : (input.paths?.specs ?? DEFAULT_SPEC_GLOBS);
  const changelogGlobs = input.paths?.changelog ?? DEFAULT_CHANGELOG_GLOBS;
  const locales = input.locales ?? ["en"];
  const threshold = input.substantiveThreshold ?? DEFAULT_THRESHOLD;
  const gitTimeoutMs = input.gitTimeoutMs ?? DEFAULT_GIT_TIMEOUT_MS;
  const out: CollectedFacts = { sessionHistory: [] };

  const hasSpecDir = input.cwd && specGlobs.length > 0
    ? specGlobs.some((g) => io.existsSync(join(input.cwd!, specRootDir(g))))
    : null;

  let entries: PorcelainEntry[] | null = null;
  if (input.includeGit !== false) {
    try {
      entries = parsePorcelainZ(
        String(io.execSync("git status --porcelain=v1 -z 2>/dev/null", { cwd: input.cwd, timeout: gitTimeoutMs })),
      );
    } catch {
      entries = null;
    }
  }

  if (entries === null) {
    out.touchedPaths = null;
    out.diffSize = null;
    out.sourceTouched = null;
    out.specsPresent = hasSpecDir;
    out.specTouched = null;
    out.specUntouched = null;
    out.testsTouched = null;
    out.testsUntouched = null;
    out.changeLogTouched = null;
    out.changeLogUntouched = null;
    out.srcChangedWithoutSpec = null;
    out.substantive = null;
  } else {
    let diffSize: number | null = null;
    try {
      const unstaged = String(io.execSync("git diff --numstat 2>/dev/null", { cwd: input.cwd, timeout: gitTimeoutMs }));
      const staged = String(io.execSync("git diff --cached --numstat 2>/dev/null", { cwd: input.cwd, timeout: gitTimeoutMs }));
      diffSize = parseNumstat(unstaged) + parseNumstat(staged);
    } catch {
      diffSize = null;
    }
    const paths = entries.map((e) => e.path);
    const specTouched = specGlobs.length > 0 && paths.some((p) => matchesAnyGlob(p, specGlobs));
    const specsPresent = specTouched ? true : hasSpecDir;
    const testsTouched = matchesAnyGlobList(paths, testGlobs);
    const changeLogTouched = matchesAnyGlobList(paths, changelogGlobs);
    const sourceTouched = matchesAnyGlobList(paths, sourceGlobs);
    const untrackedSrc = entries.some((e) => e.status.trim() === "??" && matchesAnyGlob(e.path, sourceGlobs));

    out.touchedPaths = paths;
    out.diffSize = diffSize;
    out.sourceTouched = sourceTouched;
    out.specsPresent = specsPresent;
    out.specTouched = specTouched;
    out.specUntouched = specsPresent === false ? false : !specTouched;
    out.testsTouched = testsTouched;
    out.testsUntouched = !testsTouched;
    out.changeLogTouched = changeLogTouched;
    out.changeLogUntouched = !changeLogTouched;
    out.srcChangedWithoutSpec = specsPresent === false ? false : sourceTouched && !specTouched;
    if (diffSize === null && !untrackedSrc) out.substantive = null;
    else out.substantive = untrackedSrc || (diffSize as number) >= threshold;
  }

  const history = readHistory(io, input.ledgerPath, input.sessionId);
  out.sessionHistory = history;
  if (history.length === 0 && (!input.ledgerPath || !io.existsSync(input.ledgerPath))) {
    out.sameFailureCount = null;
    out.editsSinceTest = null;
  } else {
    out.sameFailureCount = trailingSameFailures(history);
    out.editsSinceTest = editsSinceTest(history);
  }

  const reply = input.replyText;
  if (typeof reply === "string" && reply.length > 0) {
    out.artifactHasStructuredAnalysis =
      /(analy[sz]e|analysis|trade-?offs?|rate.?limit|architect|schema|design)/i.test(reply);
    out.artifactMissingHtml = !/(<html|<\/?\w+>|\bhtml\b|\.html\b)/i.test(reply);
    const enClaim = /\b(done|completed|fixed|implemented|finished|all tests pass)\b/i.test(reply);
    const itClaim = locales.includes("it") && /\b(finito|completato|sistemato|risolto)\b/i.test(reply);
    out.completionClaim = enClaim || itClaim;
    out.verificationMissing = out.completionClaim === true && out.editsSinceTest !== null
      ? out.editsSinceTest > 0
      : null;
  } else {
    out.artifactHasStructuredAnalysis = null;
    out.artifactMissingHtml = null;
    out.completionClaim = null;
    out.verificationMissing = null;
  }

  const turns = (input.history ?? []).slice(-3);
  out.deicticAntecedentInLast3 = turns.some((t) =>
    /[\w.-]+\/[\w.-]+|[\w-]+\.[A-Za-z]{1,5}/.test(t),
  );

  return out;
}

function matchesAnyGlobList(paths: readonly string[], patterns: readonly string[]): boolean {
  if (patterns.length === 0) return false;
  return paths.some((p) => matchesAnyGlob(p, patterns));
}
