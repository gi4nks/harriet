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
  then: { action: stop_veto, reason: "update SPEC-015" }
`;

const gateFacts: FactInput = {
  touchedPaths: ["src/core/policy.ts"],
  substantive: true,
  specTouched: false,
  specUntouched: true,
  srcChangedWithoutSpec: true,
};

const baseDeps = (over: Partial<AdapterDeps> = {}): AdapterDeps => ({ rulesSource: RULES, now: "2026-09-17T00:00:00.000Z", ...over });

describe("codex adapter — prompt", () => {
  it("benign prompt passes untouched", () => {
    const out = handleCodexEvent("prompt", { prompt: "hello", session_id: "s", cwd: "/r" }, baseDeps());
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("short deictic triggers require_clarify -> block (codex can force rephrase)", () => {
    const out = handleCodexEvent("prompt", { prompt: "fix it", session_id: "s", cwd: "/r" }, baseDeps());
    expect(out.kind).toBe("block");
    expect((out as { reason: string }).reason).toContain("ONE question");
  });

  it("NUDGE band yields injected context, not a block", () => {
    const out = handleCodexEvent(
      "prompt",
      { prompt: "analyze rate limiting", session_id: "s", cwd: "/r" },
      baseDeps({ collect: () => ({ artifactHasStructuredAnalysis: true, artifactMissingHtml: true }) }),
    );
    expect(out).toEqual<CodexStdout>({ kind: "context", text: "[harriet:nudge] deliver as HTML report" });
  });

  it("merges multiple prompt nudges in a single context output instead of dropping later ones (F-10)", () => {
    const MULTI = `- id: n1
  when: { band: PASS }
  then: { action: inject_nudge, text: "first reminder" }
- id: n2
  when: { band: PASS }
  then: { action: inject_context, text: "second reminder" }
`;
    const out = handleCodexEvent("prompt", { prompt: "hello", session_id: "s", cwd: "/r" }, { rulesSource: MULTI });
    expect(out).toEqual<CodexStdout>({
      kind: "context",
      text: "[harriet:n1] first reminder\n[harriet:n2] second reminder",
    });

    const TEXT_REF = `- id: ref1
  when: { band: PASS }
  then: { action: inject_nudge, text_ref: "templates/ask-one-question.md" }
`;
    expect(handleCodexEvent("prompt", { prompt: "hello", session_id: "s" }, { rulesSource: TEXT_REF })).toEqual<CodexStdout>({
      kind: "context",
      text: "[harriet:ref1] see templates/ask-one-question.md",
    });
  });
});

describe("codex adapter — stop", () => {
  it("blocks with reason when a stop_veto is owed (re-entry 0 of cap 1)", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: false }, baseDeps({ collect: () => gateFacts }));
    expect(out.kind).toBe("block");
    expect((out as { reason: string }).reason).toContain("SPEC-015");
  });

  it("fails open to pass once re-entries hit the cap", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: true }, baseDeps({ collect: () => gateFacts, stopContinuations: 1, budgets: { maxContinuations: 1 } }));
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("no obligations -> pass", () => {
    const out = handleCodexEvent("stop", { session_id: "s", cwd: "/r", stop_hook_active: false }, baseDeps({ collect: () => ({}) }));
    expect(out).toEqual<CodexStdout>({ kind: "pass" });
  });
});

describe("codex adapter — pre_tool", () => {
  const TOOL_SRC = `- id: deny-destructive-shell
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

  it("honours permission_mode fact: bypassPermissions suppresses bypassable deny", () => {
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

describe("codex adapter — session/compact & ledger", () => {
  it("session_start and post_compact pass when there is no open state", () => {
    expect(handleCodexEvent("session_start", { source: "startup", session_id: "s", cwd: "/r" }, baseDeps())).toEqual<CodexStdout>({ kind: "pass" });
    expect(handleCodexEvent("post_compact", { session_id: "s", cwd: "/r" }, baseDeps())).toEqual<CodexStdout>({ kind: "pass" });
  });

  it("re-injects open state at session start and after compaction", () => {
    const deps = baseDeps({ openState: () => "active task: spec-sync update pending" });
    expect(handleCodexEvent("session_start", { source: "startup", session_id: "s", cwd: "/r" }, deps)).toEqual<CodexStdout>({
      kind: "context",
      text: "active task: spec-sync update pending",
    });
    expect(handleCodexEvent("post_compact", { session_id: "s", cwd: "/r" }, deps)).toEqual<CodexStdout>({
      kind: "context",
      text: "active task: spec-sync update pending",
    });
  });

  it("persists prompt and tool observations and invalidates cache on post_bash/post_edit", () => {
    const writes: string[] = [];
    let cacheCleared = false;
    const io = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      appendFileSync: (_path: string, data: string) => writes.push(data),
      readFileSync: () => "",
    };
    const cacheIo = {
      existsSync: () => true,
      mkdirSync: () => undefined,
      readFileSync: () => "",
      writeFileSync: () => undefined,
      unlinkSync: () => { cacheCleared = true; },
    };
    const deps = baseDeps({
      ledger: { io, path: "/tmp/harriet-test.jsonl" },
      cachePath: "/cache/s/facts.json",
      cacheIo,
      collect: () => gateFacts,
    });
    handleCodexEvent("stop", { session_id: "s", cwd: "/r" }, deps);
    handleCodexEvent("pre_bash", { session_id: "s", cwd: "/r", tool_name: "Bash", tool_input: { command: "make test" } }, deps);
    handleCodexEvent("post_bash", { session_id: "s", cwd: "/r", tool_name: "Bash", success: true, tool_input: { command: "make frontend-test" } }, deps);
    expect(writes).toHaveLength(4); // stop + pre_tool + tool_result + test_run
    expect(cacheCleared).toBe(true);
    expect(JSON.parse(writes[3]!)).toMatchObject({ event: "test_run", outcome: "pass" });
  });

  it("does not mark a failed test command as verified", () => {
    const writes: string[] = [];
    const io = {
      existsSync: () => true,
      mkdirSync: () => undefined,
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
  it("always emits valid JSON on stdout with exit 0", () => {
    for (const out of ["pass", "block", "context", "rewrite"] as const) {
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

  it("serializes event-specific shapes properly", () => {
    expect(JSON.parse(serializeCodex({ kind: "block", reason: "nope" }).stdout)).toEqual({ decision: "block", reason: "nope" });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "hi" }, "prompt").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "hi" } });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "hi" }, "session_start").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hi" } });
    expect(JSON.parse(serializeCodex({ kind: "rewrite", input: { x: 1 } }, "pre_bash").stdout)).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { x: 1 } } });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "Complete follow-up." }, "stop").stdout)).toEqual({ decision: "block", reason: "Complete follow-up." });
    expect(JSON.parse(serializeCodex({ kind: "context", text: "Open state" }, "post_compact").stdout)).toEqual({});
  });
});
