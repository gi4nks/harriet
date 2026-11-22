import { describe, it, expect } from "vitest";
import { runTurn, runTool } from "./orchestrator.js";
import { parseRules, evaluate, type Rule } from "./policy.js";
import type { FactInput } from "./triage.js";
import type { LedgerRecord } from "./ledger.js";

const TOOL_SRC = `- id: deny-destructive-shell
  when: { tool: "Bash", arg_match: "rm\\s+-rf|\\.env|docker-compose\\s+down\\s+-v" }
  then: { action: gate_deny, reason: "Blocked by safety gate" }
- id: loop-break
  allow_bypass_permissions: false
  when: { tool: "Bash", same_failure_gte: 3 }
  then: { action: gate_deny, reason: "3x identical failure; switch strategy" }
- id: sanitize-write
  when: { tool: "Write", arg_match: "secret" }
  then: { action: gate_rewrite, rewrite_arg: "path", rewrite_value: "redacted" }
- id: prompt-only
  when: { band: REQUIRE }
  then: { action: inject_nudge, text: "nope" }
`;
const TOOL_RULES = parseRules(TOOL_SRC).rules;

const SAMPLE = `- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true }
  then: { action: stop_veto, obligation: "update docs/specs/SPEC-*" }
- id: clarify-deictic
  when: { band: REQUIRE, len_lt: 8, has_deictic: true }
  then: { action: inject_nudge, text: "ask one question" }
`;
const { rules } = parseRules(SAMPLE);

const gateFacts = (): FactInput => ({
  touchedPaths: ["src/core/policy.ts"],
  substantive: true,
  specTouched: false,
  specUntouched: true,
  srcChangedWithoutSpec: true,
});

describe("A4 runTurn — decisions", () => {
  it("observe-only records candidates without applying them", () => {
    const out = runTurn(
      { prompt: "fix it", host: "codex", session: "s", turnId: 1 },
      { rules, observeOnly: true },
    );
    expect(out.observedActions.map((a) => a.ruleId)).toEqual(["clarify-deictic"]);
    expect(out.actions).toEqual([]);
    expect(out.rows[0]!.action).toBe("inject_nudge");
    expect(out.continuations).toBe(0);
  });

  it("PASS: benign turn with no matching rules emits a single pass row", () => {
    const out = runTurn({ prompt: "hello", host: "codex", session: "s", turnId: 1 }, { rules });
    expect(out.band).toBe("PASS");
    expect(out.actions).toEqual([]);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.action).toBe("pass");
    expect(out.rows[0]!.band).toBe("PASS");
  });

  it("REQUIRE: short deictic fires the clarify nudge (and supports opt-in locales)", () => {
    const out = runTurn(
      { prompt: "fix it", host: "opencode", session: "s", turnId: 2, facts: { deicticAntecedentInLast3: false } },
      { rules },
    );
    expect(out.band).toBe("REQUIRE");
    expect(out.actions.map((a) => a.kind)).toEqual(["inject_nudge"]);
    expect(out.actions[0]!.ruleId).toBe("clarify-deictic");

    const itDefault = runTurn({ prompt: "sistemalo", host: "opencode", session: "s", turnId: 3 }, { rules });
    expect(itDefault.band).toBe("PASS");

    const itEnabled = runTurn({ prompt: "sistemalo", host: "opencode", session: "s", turnId: 4 }, { rules, locales: ["en", "it"] });
    expect(itEnabled.band).toBe("REQUIRE");
  });

  it("GATE: substantive src change without spec yields a stop_veto and counts a continuation", () => {
    const out = runTurn({ prompt: "add caching", host: "codex", session: "s", turnId: 3, facts: gateFacts() }, { rules, budgets: { maxContinuations: 2 } });
    expect(out.band).toBe("GATE");
    expect(out.actions.map((a) => a.kind)).toContain("stop_veto");
    expect(out.continuations).toBe(1);
  });

  it("Budget: over the continuation cap, the stop_veto is dropped and band fails open to PASS", () => {
    const out = runTurn(
      { prompt: "add caching", host: "codex", session: "s", turnId: 4, facts: gateFacts(), stopContinuations: 1 },
      { rules, budgets: { maxContinuations: 1 } },
    );
    expect(out.actions.map((a) => a.kind)).not.toContain("stop_veto");
    expect(out.band).toBe("PASS");
    expect(out.continuations).toBe(0);
    expect(out.rows[0]!.action).toBe("pass");
  });

  it("fail-open: unknown substance never gates", () => {
    const out = runTurn({ prompt: "add caching", host: "codex", session: "s", turnId: 5, facts: { touchedPaths: ["src/a.ts"] } }, { rules });
    expect(out.band).toBe("PASS");
  });

  it("executes actions and measures injected bytes", () => {
    const extra: Rule[] = [
      { id: "n", when: { band: "PASS", len_gte: 0 }, then: { action: "inject_context", text: "hello harriet" } },
    ];
    const out = runTurn({ prompt: "hello", host: "pi", session: "s", turnId: 6 }, { rules: extra });
    expect(out.actions[0]!.kind).toBe("inject_context");
    expect(out.rows.find((r) => r.action === "inject_context")!.bytes_injected).toBe(13);
  });

  it("counts UTF-8 bytes for non-ASCII nudges in both budget and ledger", () => {
    const extra: Rule[] = [
      { id: "emoji", when: { band: "PASS" }, then: { action: "inject_nudge", text: "😀" } },
    ];
    const event = { prompt: "hello", host: "codex" as const, session: "s", turnId: 10 };
    const rejected = runTurn(event, { rules: extra, budgets: { nudgeBytes: 3 } });
    expect(rejected.actions).toEqual([]);
    expect(rejected.rows[0]!.action).toBe("pass");

    const accepted = runTurn(event, { rules: extra, budgets: { nudgeBytes: 4 } });
    expect(accepted.actions).toHaveLength(1);
    expect(accepted.rows[0]!.bytes_injected).toBe(4);
  });

  it("counts the adapter fallback text reference once when no inline text is provided", () => {
    const extra: Rule[] = [
      { id: "reference", when: { band: "PASS" }, then: { action: "inject_context", text_ref: "é.md" } },
    ];
    const out = runTurn({ prompt: "hello", host: "codex", session: "s", turnId: 11 }, { rules: extra });
    expect(out.rows[0]!.bytes_injected).toBe(new TextEncoder().encode("é.md").byteLength);
  });
});

describe("A4 runTurn — ledger wiring", () => {
  it("appends one row per action/decision to the provided sink", () => {
    const written: LedgerRecord[] = [];
    runTurn({ prompt: "fix it", host: "codex", session: "s", turnId: 7, facts: { deicticAntecedentInLast3: false } }, {
      rules,
      sink: (r) => written.push(r),
    });
    expect(written).toHaveLength(1);
    expect(written[0]!.host).toBe("codex");
    expect(written[0]!.session).toBe("s");
    expect(written[0]!.band).toBe("REQUIRE");
    expect(written[0]!.rule_id).toBe("clarify-deictic");
  });

  it("returns rows with the exact snake_case ledger keys", () => {
    const out = runTurn({ prompt: "hello", host: "codex", session: "s", turnId: 8 }, { rules });
    expect(Object.keys(out.rows[0]!).sort()).toEqual(
      ["action", "band", "bytes_injected", "event", "host", "session", "ts"].sort(),
    );
  });

  it("throws on a malformed rules table", () => {
    expect(() =>
      runTurn({ prompt: "x", host: "codex", session: "s", turnId: 9 }, { rulesSource: "- id: broken\n  when: { touched: \"src/**\"\n  then: { action: stop_veto }\n" }),
    ).toThrow();
  });
});

describe("A2+ runTool — tool-level gating (UC-4/UC-5)", () => {
  it("denies a dangerous Bash command", () => {
    const out = runTool({ tool: "Bash", args: { command: "rm -rf /data" }, host: "codex", session: "s", turnId: 1 }, { rules: TOOL_RULES });
    expect(out.actions.map((a) => a.ruleId)).toEqual(["deny-destructive-shell"]);
    expect(out.actions[0]!.kind).toBe("gate_deny");
    expect(out.rows[0]!.event).toBe("pre_tool");
    expect(out.rows[0]!.action).toBe("gate_deny");
  });

  it("breaks a stagnation loop after the failure threshold even with bypassPermissions", () => {
    const out = runTool(
      { tool: "Bash", args: { command: "make test" }, permission_mode: "bypassPermissions", sameFailureCount: 3, host: "codex", session: "s", turnId: 2 },
      { rules: TOOL_RULES },
    );
    expect(out.actions.map((a) => a.ruleId)).toContain("loop-break");
  });

  it("does NOT trip the loop rule below threshold", () => {
    const out = runTool({ tool: "Bash", args: { command: "make test" }, sameFailureCount: 2, host: "codex", session: "s", turnId: 2 }, { rules: TOOL_RULES });
    expect(out.actions).toEqual([]);
  });

  it("rewrites args via a static patch", () => {
    const out = runTool({ tool: "Write", args: { path: "secrets.txt" }, host: "codex", session: "s", turnId: 3 }, { rules: TOOL_RULES });
    expect(out.actions[0]!.kind).toBe("gate_rewrite");
    expect(out.actions[0]!.rewrite).toEqual({ key: "path", value: "redacted" });
  });

  it("bypassPermissions suppresses bypassable deny-gates", () => {
    const out = runTool({ tool: "Bash", args: { command: "rm -rf /" }, permission_mode: "bypassPermissions", host: "codex", session: "s", turnId: 4 }, { rules: TOOL_RULES });
    expect(out.actions).toEqual([]);
  });

  it("runTool ignores prompt-only rules", () => {
    const out = runTool({ tool: "Read", args: { path: "x" }, host: "codex", session: "s", turnId: 5 }, { rules: TOOL_RULES });
    expect(out.actions.map((a) => a.ruleId)).not.toContain("prompt-only");
  });

  it("evaluate ignores tool-only rules", () => {
    const actions = evaluate(
      "PASS",
      {
        promptTokenCount: 5,
        verbClass: null,
        hasDeictic: false,
        deicticAntecedentInLast3: null,
        diffSize: 0,
        touchedPaths: [],
        specTouched: false,
        specUntouched: true,
        sessionHistory: [],
        sameFailureCount: null,
        editsSinceTest: null,
        artifactHasStructuredAnalysis: null,
        artifactMissingHtml: null,
        srcChangedWithoutSpec: false,
        substantive: false,
      },
      TOOL_RULES,
    );
    expect(actions).toEqual([]);
  });
});
