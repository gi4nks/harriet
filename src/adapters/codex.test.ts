import { describe, it, expect } from "vitest";
import { handleCodexEvent, serializeCodex, type CodexStdout, type AdapterDeps } from "./codex.js";
import type { FactInput } from "../core/triage.js";

const RULES = `- id: clarify
  when: { band: REQUIRE, has_deictic: true }
  then: { action: require_clarify, reason: "Ambiguous referent; ask ONE question" }
- id: nudge
  when: { band: NUDGE }
  then: { action: inject_nudge, text: "deliver as HTML report" }
- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, reason: "update SPEC-005 + changelog" }
`;

const gateFacts: FactInput = {
  touchedPaths: ["src/recovery/controller.ts"],
  substantive: true,
  specTouched: false,
  specUntouched: true,
  srcChangedWithoutSpec: true,
};

const baseDeps = (over: Partial<AdapterDeps> = {}): AdapterDeps => ({ rulesSource: RULES, now: "2026-09-17T00:00:00.000Z", ...over });

describe("codex adapter — prompt", () => {
  it("benign prompt passes untouched", () => {
    const out = handleCodexEvent("prompt", { prompt: "ciao", session_id: "s", cwd: "/r" }, baseDeps());
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("short deictic triggers require_clarify → block (codex can force rephrase)", () => {
    const out = handleCodexEvent("prompt", { prompt: "sistemalo", session_id: "s", cwd: "/r" }, baseDeps());
    expect(out.kind).toBe("block");
    expect((out as { reason: string }).reason).toContain("ONE question");
  });

  it("NUDGE band yields injected context, not a block", () => {
    const out = handleCodexEvent(
      "prompt",
      { prompt: "analyze rate limiting", session_id: "s", cwd: "/r" },
      baseDeps({ collect: () => ({ artifactHasStructuredAnalysis: true, artifactMissingHtml: true }) })
    );
    expect(out).toEqual<CodexStdout>({ kind: "context", text: "[harness:nudge] deliver as HTML report" });
  });
});

describe("codex adapter — stop", () => {
  it("blocks with reason when a stop_veto is owed (re-entry 0 of cap 1)", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: false }, baseDeps({ collect: () => gateFacts }));
    expect(out.kind).toBe("block");
    expect((out as { reason: string }).reason).toContain("SPEC-005");
  });

  it("fails open to pass once re-entries hit the I-5 cap", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: true }, baseDeps({ collect: () => gateFacts, stopContinuations: 1, budgets: { maxContinuations: 1 } }));
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("no obligations → pass", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: false }, baseDeps({ collect: () => ({}) }));
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });
});

describe("codex adapter — pre_tool (tool gating now live)", () => {
  const TOOL_SRC = `- id: deny-secrets
  when: { tool: "Bash", arg_match: "rm\\s+-rf|\\.env" }
  then: { action: gate_deny, reason: "Blocked by safety gate" }
- id: force-dry
  when: { tool: "Bash", arg_match: "make deploy" }
  then: { action: gate_rewrite, rewrite_arg: "command", rewrite_value: "make deploy --dry-run" }
`;
  const toolDeps = (over: Partial<AdapterDeps> = {}): AdapterDeps => ({ rulesSource: TOOL_SRC, now: "2026-09-17T00:00:00.000Z", ...over });

  it("blocks a dangerous command (deny)", () => {
    const out = handleCodexEvent("pre_bash", { tool_name: "Bash", tool_input: { command: "rm -rf /data" }, session_id: "s", cwd: "/r" }, toolDeps());
    expect(out).toEqual<CodexStdout>({ kind: "block", reason: "Blocked by safety gate" });
  });

  it("rewrites args via static patch", () => {
    const out = handleCodexEvent("pre_bash", { tool_name: "Bash", tool_input: { command: "make deploy" }, session_id: "s", cwd: "/r" }, toolDeps());
    expect(out).toEqual<CodexStdout>({ kind: "rewrite", input: { command: "make deploy --dry-run" } });
  });

  it("passes a harmless command", () => {
    const out = handleCodexEvent("pre_bash", { tool_name: "Bash", tool_input: { command: "make test" }, session_id: "s", cwd: "/r" }, toolDeps());
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("honours permission_mode fact: bypassPermissions suppresses the deny", () => {
    const out = handleCodexEvent("pre_bash", { tool_name: "Bash", tool_input: { command: "rm -rf /" }, permission_mode: "bypassPermissions", session_id: "s", cwd: "/r" }, toolDeps());
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("collects facts at most once on policy events and zero times on lifecycle/post-tool events", () => {
    const calls: string[] = [];
    const deps = toolDeps({
      collect: (_payload, event) => {
        calls.push(event ?? "unknown");
        return {};
      },
    });
    handleCodexEvent("pre_bash", { tool_name: "Bash", tool_input: { command: "echo ok" }, session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("post_bash", { tool_name: "Bash", tool_input: { command: "echo ok" }, success: true, session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("post_edit", { tool_name: "Edit", success: true, session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("session_start", { source: "startup", session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("post_compact", { session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("interrupt", { session_id: "s", cwd: "/r" }, deps);
    expect(calls).toEqual(["pre_bash"]);
  });
});

describe("codex adapter — session/compact", () => {
  it("session_start and post_compact pass when there is no open state", () => {
    expect(handleCodexEvent("session_start", { source: "startup", session_id: "s", cwd: "/r" }, baseDeps())).toEqual<CodexStdout>({ kind: "pass" });
    expect(handleCodexEvent("post_compact", { session_id: "s", cwd: "/r" }, baseDeps())).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("re-injects open state at session start and after compaction", () => {
    const deps = baseDeps({ openState: () => "active task: SPEC-005 update pending" });
    expect(handleCodexEvent("session_start", { source: "startup", session_id: "s", cwd: "/r" }, deps)).toEqual<CodexStdout>({
      kind: "context",
      text: "active task: SPEC-005 update pending",
    });
    expect(handleCodexEvent("post_compact", { session_id: "s", cwd: "/r" }, deps)).toEqual<CodexStdout>({
      kind: "context",
      text: "active task: SPEC-005 update pending",
    });
  });
});

describe("codex adapter — ledger seam", () => {
  it("persists prompt and tool observations through the injected ledger", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    const deps = baseDeps({
      ledger: { io, path: "/tmp/harriet-test.jsonl" },
      collect: () => gateFacts,
    });
    handleCodexEvent("stop", { session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("pre_bash", { session_id: "s", cwd: "/r", tool_name: "Bash", tool_input: { command: "make test" } }, deps);
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[0]!).session).toBe("s");
    expect(JSON.parse(writes[1]!).event).toBe("pre_tool");
  });

  it("records a completed edit for subsequent loop facts", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    handleCodexEvent("post_edit", {
      session_id: "s", cwd: "/r", tool_name: "Edit", success: true,
    }, baseDeps({ ledger: { io, path: "/tmp/harriet-test.jsonl" } }));
    expect(JSON.parse(writes[0]!).action).toBe("tool_result");
    expect(JSON.parse(writes[0]!).tool).toBe("edit");
  });

  it("records Bash failures for the loop breaker", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    handleCodexEvent("post_bash", {
      session_id: "s", cwd: "/r", tool_name: "Bash", success: false, error: "test failed",
    }, baseDeps({ ledger: { io, path: "/tmp/harriet-test.jsonl" } }));
    expect(JSON.parse(writes[0]!).event).toBe("failure");
    expect(JSON.parse(writes[0]!).tool).toBe("bash");
  });

  it("records a passing test command so the pending-verification nudge clears", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: (_path: string, _opts: { recursive: boolean }) => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    handleCodexEvent("post_bash", {
      session_id: "s", cwd: "/r", tool_name: "Bash", success: true,
      tool_input: { command: "cd picot && npm test -- --run" },
    }, baseDeps({ ledger: { io, path: "/tmp/harriet-test.jsonl", now: "2026-10-07T12:00:00.000Z" } }));
    expect(JSON.parse(writes[0]!).event).toBe("tool_result");
    expect(JSON.parse(writes[1]!)).toMatchObject({
      event: "test_run", action: "test_run", outcome: "pass", session: "s",
    });
  });

  it("records a passing make test target with a project-specific prefix", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: (_path: string, _opts: { recursive: boolean }) => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    handleCodexEvent("post_bash", {
      session_id: "s", cwd: "/r", tool_name: "Bash", success: true,
      tool_input: { command: "make frontend-test" },
    }, baseDeps({ ledger: { io, path: "/tmp/harriet-test.jsonl", now: "2026-10-11T18:00:00.000Z" } }));

    expect(JSON.parse(writes[1]!)).toMatchObject({
      event: "test_run", action: "test_run", outcome: "pass", session: "s",
    });
  });

  it("does not mark a failed test command as verified", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: (_path: string, _opts: { recursive: boolean }) => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    handleCodexEvent("post_bash", {
      session_id: "s", tool_name: "Bash", success: false, error: "tests failed",
      tool_input: { command: "npm test" },
    }, baseDeps({ ledger: { io, path: "/tmp/harriet-test.jsonl" } }));
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]!).event).toBe("failure");
  });
});

describe("codex adapter — serialize", () => {
  it("always emits valid JSON on stdout with exit 0 (Stop-safe)", () => {
    for (const out of (["pass", "block", "context", "rewrite"] as const)) {
      const payload: CodexStdout =
        out === "pass" ? { kind: "pass" }
        : out === "block" ? { kind: "block", reason: "r" }
        : out === "context" ? { kind: "context", text: "t" }
        : { kind: "rewrite", input: { a: 1 } };
      const s = serializeCodex(payload);
      expect(s.exitCode).toBe(0);
      expect(() => JSON.parse(s.stdout)).not.toThrow();
    }
  });
  it("block carries decision+reason; context carries the event name; rewrite carries updatedInput", () => {
    expect(JSON.parse(serializeCodex({ kind: "block", reason: "nope" }).stdout)).toEqual({ decision: "block", reason: "nope" });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "hi" }, "prompt").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "hi" } });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "hi" }, "session_start").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hi" } });
    expect(JSON.parse(serializeCodex({ kind: "rewrite", input: { x: 1 } }, "pre_bash").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { x: 1 } } });
  });

  it("serializes a Stop continuation using Codex's decision+reason shape", () => {
    const result = serializeCodex({ kind: "block", reason: "Run the required verification." }, "stop");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: "Run the required verification." });
  });

  it("serializes Stop context as a continuation prompt, not hookSpecificOutput", () => {
    const result = serializeCodex({ kind: "context", text: "Complete the required follow-up." }, "stop");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: "Complete the required follow-up." });
  });

  it("does not emit unsupported hookSpecificOutput for PostCompact", () => {
    const result = serializeCodex({ kind: "context", text: "Open state" }, "post_compact");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({});
  });
});
