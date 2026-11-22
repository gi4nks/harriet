import { describe, it, expect } from "vitest";
import { handleClaudeCodeEvent, serializeClaudeCode } from "./claude-code.js";
import { createHostRuntime } from "../runtime/host-runtime.js";
import type { CacheIo } from "../core/facts-cache.js";
import type { Io } from "../core/facts.js";
import type { LedgerIo } from "../core/ledger.js";

function testRuntime(yamlSource: string) {
  const files = new Map<string, string>([["/repo/.harriet.yaml", yamlSource]]);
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
  return createHostRuntime({
    homeDir: "/home/test",
    env: {},
    configIo,
    ledgerIo,
    ledgerPath: "/ledger.jsonl",
    factsIo,
    cacheIo,
    cacheRoot: "/cache",
  });
}

describe("claude-code adapter", () => {
  const cfg = `version: 1
extends:
  - preset:safety
  - preset:verification
  - preset:clarify
rules:
  - id: rewrite-deploy
    when: { tool: Bash, arg_match: "^make deploy$" }
    then: { action: gate_rewrite, rewrite_arg: command, rewrite_value: "make deploy --dry-run" }
`;

  it("blocks destructive commands and .env reads using file_path normalization", () => {
    const rt = testRuntime(cfg);
    const bashOut = handleClaudeCodeEvent("PreToolUse", {
      session_id: "s1",
      cwd: "/repo",
      tool_name: "Bash",
      tool_input: { command: "rm -rf /tmp/data" },
    }, rt);
    expect(bashOut.kind).toBe("block");
    expect(JSON.parse(serializeClaudeCode(bashOut, "PreToolUse").stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Blocked by safety gate (destructive command)",
      },
    });

    const readOut = handleClaudeCodeEvent("PreToolUse", {
      session_id: "s1",
      cwd: "/repo",
      tool_name: "Read",
      tool_input: { file_path: "/repo/.env.local" },
    }, rt);
    expect(readOut.kind).toBe("block");
  });

  it("rewrites matching PreToolUse commands and preserves updatedInput", () => {
    const rt = testRuntime(cfg);
    const out = handleClaudeCodeEvent("PreToolUse", {
      session_id: "s1",
      cwd: "/repo",
      tool_name: "Bash",
      tool_input: { command: "make deploy" },
    }, rt);
    expect(out.kind).toBe("rewrite");
    expect(JSON.parse(serializeClaudeCode(out, "PreToolUse").stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: { command: "make deploy --dry-run" },
      },
    });
  });

  it("injects UserPromptSubmit context and enforces Stop completion verification", () => {
    const rt = testRuntime(cfg);
    const promptDecision = handleClaudeCodeEvent("UserPromptSubmit", {
      session_id: "s2",
      cwd: "/repo",
      prompt: "fix it",
    }, rt);
    expect(promptDecision.kind).toBe("context");
    expect(JSON.parse(serializeClaudeCode(promptDecision, "UserPromptSubmit").stdout)).toMatchObject({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit" },
    });

    // Record an edit without running tests
    handleClaudeCodeEvent("PostToolUse", {
      session_id: "s2",
      cwd: "/repo",
      tool_name: "Edit",
      tool_input: { file_path: "src/a.ts" },
      tool_response: { is_error: false },
    }, rt);

    // Claim completion -> Stop blocks
    const stopDecision = handleClaudeCodeEvent("Stop", {
      session_id: "s2",
      cwd: "/repo",
      last_assistant_message: "All done, fixed the bug.",
      stop_hook_active: false,
    }, rt);
    expect(stopDecision.kind).toBe("block");
    expect(JSON.parse(serializeClaudeCode(stopDecision, "Stop").stdout)).toMatchObject({
      decision: "block",
    });

    // Pass on SessionStart with no open failures/specs
    const startDecision = handleClaudeCodeEvent("SessionStart", { session_id: "fresh", cwd: "/repo" }, rt);
    expect(JSON.parse(serializeClaudeCode(startDecision, "SessionStart").stdout)).toEqual({});

    // Lowercase snake-case aliases, PostToolUse test_run clearing, Stop context, and SessionStart open obligations
    handleClaudeCodeEvent("post_tool", {
      session_id: "s2",
      cwd: "/repo",
      tool_name: "Bash",
      tool_input: { cmd: "npm test" },
      is_error: false,
    }, rt);
    const cleanStop = handleClaudeCodeEvent("stop", { session_id: "s2", cwd: "/repo", last_assistant_message: "All done" }, rt);
    expect(cleanStop.kind).toBe("pass");

    // Failed post_tool triggers SessionStart additionalContext
    handleClaudeCodeEvent("PostToolUse", {
      session_id: "s3",
      cwd: "/repo",
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_response: { is_error: true, error: "fail 1" },
    }, rt);
    const startWithDebt = handleClaudeCodeEvent("SessionStart", { session_id: "s3", cwd: "/repo" }, rt);
    expect(JSON.parse(serializeClaudeCode(startWithDebt, "SessionStart").stdout)).toMatchObject({
      hookSpecificOutput: { hookEventName: "SessionStart" },
    });

    // Stop context serialization
    expect(JSON.parse(serializeClaudeCode({ kind: "context", text: "nudge", actions: [], observedActions: [], rows: [] }, "Stop").stdout)).toEqual({
      decision: "block",
      reason: "nudge",
    });
    expect(JSON.parse(serializeClaudeCode({ kind: "block", actions: [], observedActions: [], rows: [] }, "UserPromptSubmit").stdout)).toMatchObject({
      decision: "block",
    });
  });
});
