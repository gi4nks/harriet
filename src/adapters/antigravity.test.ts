import { describe, it, expect } from "vitest";
import { handleAntigravityEvent, serializeAntigravity } from "./antigravity.js";
import { createHostRuntime } from "../runtime/host-runtime.js";
import type { CacheIo } from "../core/facts-cache.js";
import type { Io } from "../core/facts.js";
import type { LedgerIo } from "../core/ledger.js";

function agyDeps(yamlSource: string, extraFiles: Record<string, string> = {}) {
  const files = new Map<string, string>([
    ["/repo/.harriet.yaml", yamlSource],
    ...Object.entries(extraFiles),
  ]);
  const configIo = { existsSync: (p: string) => files.has(p), readFileSync: (p: string) => files.get(p) ?? "" };
  const ledgerIo: LedgerIo = {
    existsSync: (p) => files.has(p),
    mkdirSync: () => undefined,
    appendFileSync: (p, d) => files.set(p, (files.get(p) ?? "") + d),
    readFileSync: (p) => files.get(p) ?? "",
  };
  const cacheIo: CacheIo = {
    existsSync: (p) => files.has(p),
    mkdirSync: () => undefined,
    readFileSync: (p) => files.get(p) ?? "",
    writeFileSync: (p, d) => files.set(p, d),
    unlinkSync: (p) => { files.delete(p); },
  };
  const factsIo: Io = {
    execSync: () => "",
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p) ?? "",
  };
  return {
    homeDir: "/home/test",
    env: {},
    configIo,
    ledgerIo,
    ledgerPath: "/ledger.jsonl",
    factsIo,
    cacheIo,
    cacheRoot: "/cache",
    readFileSync: (p: string) => files.get(p) ?? "",
  };
}

describe("antigravity adapter", () => {
  const cfg = `version: 1
extends:
  - preset:safety
  - preset:verification
`;

  it("maps run_command and view_file toolCalls and serializes deny", () => {
    const deps = agyDeps(cfg);
    const rt = createHostRuntime(deps);

    const cmdDecision = handleAntigravityEvent("PreToolUse", {
      conversationId: "conv-1",
      workspacePaths: ["/repo"],
      toolCall: { name: "run_command", args: { CommandLine: "git push --force origin main" } },
    }, rt);
    expect(cmdDecision.kind).toBe("block");
    expect(JSON.parse(serializeAntigravity(cmdDecision, "PreToolUse").stdout)).toEqual({
      decision: "deny",
      reason: "Blocked by safety gate (force push)",
    });

    const readDecision = handleAntigravityEvent("PreToolUse", {
      conversationId: "conv-1",
      workspacePaths: ["/repo"],
      toolCall: { name: "view_file", args: { AbsolutePath: "/repo/.env" } },
    }, rt);
    expect(readDecision.kind).toBe("block");
  });

  it("records edits and extracts latest PLANNER_RESPONSE from transcript on Stop", () => {
    const transcript = [
      JSON.stringify({ type: "USER_INPUT", content: "fix bug" }),
      JSON.stringify({ type: "PLANNER_RESPONSE", content: "All fixed and completed." }),
    ].join("\n");
    const deps = agyDeps(cfg, { "/home/test/transcript.jsonl": transcript });

    handleAntigravityEvent("PostToolUse", {
      conversationId: "conv-2",
      workspacePaths: ["/repo"],
      toolCall: { name: "write_to_file", args: { TargetFile: "/repo/src/a.ts" } },
      toolResult: { isError: false },
    }, deps);

    const stopDecision = handleAntigravityEvent("Stop", {
      conversationId: "conv-2",
      workspacePaths: ["/repo"],
      transcriptPath: "~/transcript.jsonl",
    }, deps);

    expect(stopDecision.kind).toBe("block");
    expect(JSON.parse(serializeAntigravity(stopDecision, "Stop").stdout)).toMatchObject({
      decision: "continue",
    });
  });

  it("handles UserPromptSubmit and SessionStart cleanly", () => {
    const deps = agyDeps(`version: 1\nextends: [preset:clarify]\n`);
    const promptOut = handleAntigravityEvent("UserPromptSubmit", {
      conversationId: "conv-3",
      workspacePaths: ["/repo"],
      prompt: "fix it",
    }, deps);
    expect(promptOut.kind).toBe("context");
    expect(JSON.parse(serializeAntigravity(promptOut, "UserPromptSubmit").stdout)).toMatchObject({
      additionalContext: expect.stringContaining("[harriet:clarify-deictic]"),
    });

    const startOut = handleAntigravityEvent("SessionStart", {
      conversationId: "conv-3",
      workspacePaths: ["/repo"],
    }, deps);
    expect(JSON.parse(serializeAntigravity(startOut, "SessionStart").stdout)).toEqual({});

    // Snake-case aliases, failed PostToolUse, rewrite serialization, Stop context serialization, invalid transcript fallback
    const failDeps = agyDeps(cfg, { "/home/test/bad.jsonl": "not-json\n" });
    handleAntigravityEvent("post_tool", {
      session_id: "conv-4",
      cwd: "/repo",
      tool_name: "run_command",
      tool_input: { command: "npm test" },
      is_error: true,
      error: "boom",
    }, failDeps);
    const stopBadTranscript = handleAntigravityEvent("stop", {
      session_id: "conv-4",
      cwd: "/repo",
      transcriptPath: "~/bad.jsonl",
    }, failDeps);
    expect(stopBadTranscript.kind).toBe("pass");

    expect(JSON.parse(serializeAntigravity({ kind: "rewrite", updatedInput: { command: "x" }, actions: [], observedActions: [], rows: [] }, "PreToolUse").stdout)).toEqual({
      decision: "allow",
      updatedInput: { command: "x" },
    });
    expect(JSON.parse(serializeAntigravity({ kind: "context", text: "nudge", actions: [], observedActions: [], rows: [] }, "Stop").stdout)).toEqual({
      decision: "continue",
      reason: "nudge",
    });
  });
});
