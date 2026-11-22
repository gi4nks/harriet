import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendRow,
  readRows,
  ledgerFilePath,
  computeOutcome,
  getOutcomeClosure,
  summarizeLedger,
  defaultLedgerIo,
  type LedgerIo,
  type LedgerRecord,
} from "./ledger.js";
import type { TurnFacts } from "./triage.js";

const now = "2026-09-17T00:00:00.000Z";

const makeIo = () => {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const io: LedgerIo = {
    existsSync: (p) => files.has(p),
    mkdirSync: (p) => {
      dirs.add(p);
    },
    appendFileSync: (p, data) => {
      files.set(p, (files.get(p) ?? "") + data);
    },
    readFileSync: (p) => files.get(p) ?? "",
  };
  return { io, files, dirs };
};

const row = (over: Partial<LedgerRecord> = {}): LedgerRecord => ({
  ts: now,
  host: "codex",
  session: "s1",
  event: "stop",
  rule_id: "spec-sync",
  band: "GATE",
  action: "stop_veto",
  bytes_injected: 0,
  ...over,
});

const tfacts = (over: Partial<TurnFacts> = {}): TurnFacts => ({
  promptTokenCount: 3,
  verbClass: "fix",
  hasDeictic: true,
  deicticAntecedentInLast3: false,
  diffSize: 30,
  touchedPaths: ["src/a.ts"],
  specTouched: false,
  specUntouched: true,
  sessionHistory: [],
  sameFailureCount: null,
  editsSinceTest: null,
  artifactHasStructuredAnalysis: null,
  artifactMissingHtml: null,
  srcChangedWithoutSpec: true,
  substantive: true,
  ...over,
});

describe("ledger.ledgerFilePath", () => {
  it("uses YYYY-MM-DD date file under base dir", () => {
    expect(ledgerFilePath("/state/ledger", new Date("2026-09-17T12:00:00Z"))).toBe(
      join("/state/ledger", "2026-09-17.jsonl"),
    );
  });
});

describe("ledger.appendRow / readRows", () => {
  it("round-trips JSONL using the real filesystem adapter under a disposable temp directory", () => {
    const root = mkdtempSync(join(tmpdir(), "harriet-ledger-"));
    try {
      const path = join(root, "ledger.jsonl");
      appendRow(defaultLedgerIo, path, row());
      expect(readRows(defaultLedgerIo, path)).toEqual([row()]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("creates the directory and writes one JSONL row", () => {
    const { io, dirs, files } = makeIo();
    const p = "/tmp/x/2026-09-17.jsonl";
    appendRow(io, p, row());
    expect(dirs.has("/tmp/x")).toBe(true);
    expect(files.get(p)).toBe(JSON.stringify(row()) + "\n");
  });

  it("serializes the exact snake_case spec keys", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    appendRow(io, p, row());
    const obj = JSON.parse(files.get(p)!.trim());
    expect(Object.keys(obj).sort()).toEqual(
      ["action", "band", "bytes_injected", "event", "host", "rule_id", "session", "ts"].sort(),
    );
  });

  it("is append-only: later rows do not overwrite earlier ones", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    appendRow(io, p, row({ rule_id: "first" }));
    const firstLine = files.get(p);
    appendRow(io, p, row({ rule_id: "second" }));
    const lines = files.get(p)!.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).rule_id).toBe("first");
    expect(JSON.parse(lines[1]!).rule_id).toBe("second");
    expect(files.get(p)!.startsWith(firstLine!)).toBe(true);
  });

  it("readRows returns [] for a missing file", () => {
    const { io } = makeIo();
    expect(readRows(io, "/nope.jsonl")).toEqual([]);
  });

  it("readRows parses valid rows and skips malformed/incomplete lines", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    files.set(
      p,
      [
        JSON.stringify(row({ rule_id: "a" })),
        "not-json",
        JSON.stringify({ ts: now, session: "s1" }),
        "",
        JSON.stringify(row({ rule_id: "b" })),
      ].join("\n"),
    );
    const rows = readRows(io, p);
    expect(rows.map((r) => r.rule_id)).toEqual(["a", "b"]);
  });
});

describe("ledger.computeOutcome", () => {
  it("labels a spec-sync stop_veto useful once the spec is touched", () => {
    expect(computeOutcome(row(), tfacts({ specTouched: true, srcChangedWithoutSpec: false }))).toBe("useful");
  });
  it("labels it noise when the obligation is still unmet", () => {
    expect(computeOutcome(row(), tfacts({ specTouched: false, srcChangedWithoutSpec: true }))).toBe("noise");
  });
  it("returns null for non-stop actions", () => {
    expect(computeOutcome(row({ action: "inject_nudge", rule_id: "x" }), tfacts())).toBeNull();
  });
});

describe("ledger.getOutcomeClosure & summarizeLedger", () => {
  it("emits one follow-up outcome row per unresolved stop_veto", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    files.set(p, JSON.stringify(row({ rule_id: "spec-sync" })) + "\n");
    const pending = getOutcomeClosure(io, p, { session: "s1", nextFacts: tfacts({ specTouched: true, srcChangedWithoutSpec: false }), now });
    expect(pending).toHaveLength(1);
    expect(pending[0]!.outcome).toBe("useful");
  });

  it("does not re-label a stop_veto that already has an outcome row", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    files.set(
      p,
      [JSON.stringify(row({ rule_id: "spec-sync" })), JSON.stringify(row({ rule_id: "spec-sync", outcome: "useful" }))].join("\n"),
    );
    expect(getOutcomeClosure(io, p, { session: "s1", nextFacts: tfacts({ specTouched: true }), now })).toHaveLength(0);
  });

  it("ignores other sessions and non-stop rows", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    files.set(
      p,
      [
        JSON.stringify(row({ session: "other" })),
        JSON.stringify(row({ rule_id: "nudge", action: "inject_nudge" })),
      ].join("\n"),
    );
    expect(getOutcomeClosure(io, p, { session: "s1", nextFacts: tfacts(), now })).toEqual([]);
  });

  it("deduplicates pending stop obligations and ignores unresolved classifications", () => {
    const { io, files } = makeIo();
    const p = "/l.jsonl";
    files.set(p, [
      JSON.stringify(row({ rule_id: "spec-sync" })),
      JSON.stringify(row({ rule_id: "spec-sync" })),
      JSON.stringify(row({ rule_id: "unclassified" })),
      JSON.stringify(row({ rule_id: undefined })),
    ].join("\n"));
    const out = getOutcomeClosure(io, p, {
      session: "s1",
      nextFacts: tfacts(),
      now,
      classify: (record) => (record.rule_id === "unclassified" ? null : "noise"),
    });
    expect(out).toHaveLength(1);
    expect(out[0]?.rule_id).toBe("spec-sync");
  });

  it("truncates open-state context to its configured bound", async () => {
    const { compileOpenState } = await import("./ledger.js");
    const summary = compileOpenState([row()], { session: "s1", limit: 10 });
    expect(summary.length).toBeLessThanOrEqual(11);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("summarizes passes, interventions, hosts, actions, and rules", () => {
    const summary = summarizeLedger([
      row({ host: "codex", action: "pass", rule_id: undefined }),
      row({ host: "claude-code", action: "gate_deny", rule_id: "deny-force-push", bytes_injected: 0 }),
      row({ host: "codex", action: "inject_nudge", rule_id: "test-after-edits", bytes_injected: 45 }),
    ]);
    expect(summary).toEqual({
      total: 3,
      passes: 1,
      interventions: 2,
      bytesInjected: 45,
      byHost: { codex: 2, "claude-code": 1 },
      byAction: { pass: 1, gate_deny: 1, inject_nudge: 1 },
      byRule: { "deny-force-push": 1, "test-after-edits": 1 },
    });
  });
});
