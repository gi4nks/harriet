import { describe, it, expect } from "vitest";
import { createHostRuntime, canonicalToolForLedger, canonicalToolForRule } from "./host-runtime.js";
import type { CacheIo } from "../core/facts-cache.js";
import type { Io } from "../core/facts.js";
import type { LedgerIo } from "../core/ledger.js";

function memHarness(cleanGit = false) {
  const files = new Map<string, string>();
  const configIo = {
    existsSync: (p: string) => files.has(p),
    readFileSync: (p: string) => files.get(p) ?? "",
  };
  const ledgerIo: LedgerIo = {
    existsSync: (p) => files.has(p),
    mkdirSync: () => undefined,
    appendFileSync: (p, data) => files.set(p, (files.get(p) ?? "") + data),
    readFileSync: (p) => files.get(p) ?? "",
  };
  const cacheIo: CacheIo = {
    existsSync: (p) => files.has(p),
    mkdirSync: () => undefined,
    readFileSync: (p) => files.get(p) ?? "",
    writeFileSync: (p, data) => files.set(p, data),
    statSize: (p) => (files.has(p) ? Buffer.byteLength(files.get(p)!, "utf8") : null),
    unlinkSync: (p) => { files.delete(p); },
  };
  const factsIo: Io = {
    execSync: (cmd) => {
      if (cleanGit) return "";
      if (cmd.includes("status")) return " M src/app.ts\u0000";
      if (cmd.includes("--cached")) return "";
      return "30\t0\tsrc/app.ts\n";
    },
    existsSync: (p) => files.has(p) || (!cleanGit && p.endsWith("docs/specs")),
    readFileSync: (p) => files.get(p) ?? "",
  };
  return { files, configIo, ledgerIo, cacheIo, factsIo };
}

describe("runtime.HostRuntime", () => {
  it("normalizes tool names for rules and ledger consistently", () => {
    expect(canonicalToolForRule("run_command")).toBe("Bash");
    expect(canonicalToolForRule("view_file")).toBe("Read");
    expect(canonicalToolForRule("write_to_file")).toBe("Edit");
    expect(canonicalToolForRule("Write")).toBe("Write");
    expect(canonicalToolForLedger("write_to_file")).toBe("edit");
    expect(canonicalToolForLedger("Bash")).toBe("bash");
  });

  it("tracks tool failures -> trips loop-break -> resets and clears debt on passing test & invalidates cache", () => {
    const h = memHarness(true);
    h.files.set("/repo/.harriet.yaml", `version: 1\nextends:\n  - preset:safety\n  - preset:verification\n`);

    const runtime = createHostRuntime({
      homeDir: "/home/test",
      env: {},
      configIo: h.configIo,
      ledgerIo: h.ledgerIo,
      ledgerPath: "/ledger/today.jsonl",
      factsIo: h.factsIo,
      cacheIo: h.cacheIo,
      cacheRoot: "/cache",
      now: () => new Date("2026-11-21T10:00:00.000Z"),
    });

    // Prompt warms cache initially
    const firstPrompt = runtime.handle({ type: "prompt", host: "claude-code", session: "s1", cwd: "/repo", prompt: "check app" });
    expect(firstPrompt.kind).toBe("pass");
    expect(h.files.has("/cache/s1/facts.json")).toBe(true);
    expect(runtime.getEmitted().size).toBe(0);

    // Stop also succeeds and warms cache
    const cleanStop = runtime.handle({ type: "stop", host: "claude-code", session: "s1", cwd: "/repo", replyText: "checked." });
    expect(cleanStop.kind).toBe("pass");

    // 3 consecutive identical Bash failures
    for (let i = 0; i < 3; i++) {
      runtime.handle({
        type: "post_tool",
        host: "claude-code",
        session: "s1",
        cwd: "/repo",
        tool: "Bash",
        args: { command: "npm test" },
        ok: false,
        signature: "exit 1",
      });
    }
    // Cache was invalidated by post_tool
    expect(h.files.has("/cache/s1/facts.json")).toBe(false);

    // Next pre_tool hits loop-break even with bypassPermissions!
    const blocked = runtime.handle({
      type: "pre_tool",
      host: "claude-code",
      session: "s1",
      cwd: "/repo",
      tool: "Bash",
      args: { command: "npm test" },
      permission_mode: "bypassPermissions",
    });
    expect(blocked.kind).toBe("block");
    expect(blocked.reason).toContain("3x identical failure");

    // Passing test command resets streak and clears verification debt
    runtime.handle({
      type: "post_tool",
      host: "claude-code",
      session: "s1",
      cwd: "/repo",
      tool: "Bash",
      args: { command: "npm test" },
      ok: true,
    });
    const afterTest = runtime.handle({
      type: "pre_tool",
      host: "claude-code",
      session: "s1",
      cwd: "/repo",
      tool: "Bash",
      args: { command: "npm test" },
    });
    expect(afterTest.kind).toBe("pass");
  });

  it("merges multiple prompt nudges and deduplicates within the runtime session", () => {
    const h = memHarness(true);
    h.files.set("/repo/.harriet.yaml", `version: 1
extends: []
rules:
  - id: n1
    when: { band: PASS }
    then: { action: inject_nudge, text: "first nudge" }
  - id: n2
    when: { band: PASS }
    then: { action: inject_context, text: "second nudge" }
`);

    const runtime = createHostRuntime({
      homeDir: "/home/test",
      env: {},
      configIo: h.configIo,
      ledgerIo: h.ledgerIo,
      ledgerPath: "/ledger/today.jsonl",
      factsIo: h.factsIo,
      cacheIo: h.cacheIo,
      cacheRoot: "/cache",
    });

    const first = runtime.handle({ type: "prompt", host: "claude-code", session: "s2", cwd: "/repo", prompt: "hello" });
    expect(first.kind).toBe("context");
    expect(first.text).toContain("[harriet:n1] first nudge");
    expect(first.text).toContain("[harriet:n2] second nudge");

    // Session-deduped on second call
    const second = runtime.handle({ type: "prompt", host: "claude-code", session: "s2", cwd: "/repo", prompt: "hello again" });
    expect(second.kind).toBe("pass");
  });

  it("fails open and surfaces config errors via onError", () => {
    const h = memHarness();
    h.files.set("/repo/.harriet.yaml", `version: 99\n`);
    const errors: string[] = [];
    const runtime = createHostRuntime({
      homeDir: "/home/test",
      env: {},
      configIo: h.configIo,
      ledgerIo: h.ledgerIo,
      factsIo: h.factsIo,
      cacheIo: h.cacheIo,
      onError: (msg) => errors.push(msg),
    });

    const out = runtime.handle({ type: "prompt", host: "codex", session: "s", cwd: "/repo", prompt: "hello" });
    expect(out.kind).toBe("pass");
    expect(out.configError).toContain("unsupported config version");
    expect(errors).toHaveLength(1);
  });

  it("restores open obligations on session_start / pre_compact", () => {
    const h = memHarness();
    const runtime = createHostRuntime({
      homeDir: "/home/test",
      env: {},
      configIo: h.configIo,
      ledgerIo: h.ledgerIo,
      ledgerPath: "/ledger/today.jsonl",
      factsIo: h.factsIo,
      cacheIo: h.cacheIo,
      cacheRoot: "/cache",
    });

    // Empty session passes
    expect(runtime.handle({ type: "session_start", host: "codex", session: "s3", cwd: "/repo" }).kind).toBe("pass");

    // Failed tool leaves unresolved obligation
    runtime.handle({ type: "post_tool", host: "codex", session: "s3", cwd: "/repo", tool: "Bash", ok: false, signature: "boom" });
    const restored = runtime.handle({ type: "pre_compact", host: "codex", session: "s3", cwd: "/repo" });
    expect(restored.kind).toBe("context");
    expect(restored.text).toContain("unresolved");
  });
});
