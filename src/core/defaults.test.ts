import { describe, it, expect } from "vitest";
import { parseRules, evaluate, evaluateTool, emittedFromHistory, lintRules } from "./policy.js";
import { classify } from "./triage.js";
import { DEFAULT_RULES_SOURCE } from "./defaults.js";
import { resolvePresetRules } from "../config/presets.js";
import { compileOpenState, owedFromLedger, type LedgerRecord } from "./ledger.js";
import type { LedgerIo } from "./ledger.js";
import { collectTurnFacts } from "./facts.js";
import { runTurn } from "./orchestrator.js";
import { createHarriet, type ChatInput, type ChatOutput } from "../adapters/opencode.js";
import { handleCodexEvent } from "../adapters/codex.js";

const { rules: defaultRules, errors } = parseRules(DEFAULT_RULES_SOURCE);
const { rules: allPresetRules } = resolvePresetRules(["all"]);
const clean = errors.length === 0;
const baseFacts = (over: Record<string, unknown> = {}) => ({
  promptTokenCount: 5,
  verbClass: null,
  hasDeictic: false,
  deicticAntecedentInLast3: null,
  diffSize: 0,
  touchedPaths: [],
  sourceTouched: false,
  specTouched: false,
  specUntouched: true,
  sessionHistory: [],
  sameFailureCount: null,
  editsSinceTest: null,
  artifactHasStructuredAnalysis: null,
  artifactMissingHtml: null,
  srcChangedWithoutSpec: false,
  substantive: false,
  ...over,
});

describe("Default presets & opt-in presets", () => {
  it("default built-in rules (safety + verification) parse and lint clean", () => {
    expect(clean).toBe(true);
    expect(lintRules(defaultRules)).toEqual([]);
    expect(defaultRules.map((r) => r.id)).toEqual([
      "deny-destructive-shell",
      "deny-env-read",
      "deny-env-read-tool",
      "deny-git-destructive",
      "deny-force-push",
      "dependency-review",
      "loop-break",
      "test-after-edits",
      "completion-verification",
      "tests-sync",
    ]);
  });

  it("all presets together lint clean and include opt-in spec-driven, clarify, and artifacts", () => {
    expect(lintRules(allPresetRules)).toEqual([]);
    expect(allPresetRules.map((r) => r.id)).toEqual([
      "deny-destructive-shell",
      "deny-env-read",
      "deny-env-read-tool",
      "deny-git-destructive",
      "deny-force-push",
      "dependency-review",
      "loop-break",
      "test-after-edits",
      "completion-verification",
      "tests-sync",
      "spec-preflight",
      "spec-sync",
      "clarify-deictic",
      "feature-report",
    ]);
  });
});

describe("UC-1 (opt-in clarify preset) — deictic under-specified request", () => {
  it("full flow: classify to REQUIRE, rule fires inject_nudge with ask-one-question reference", () => {
    const { band, facts } = classify("fix it", { deicticAntecedentInLast3: false });
    const actions = evaluate(band, facts, allPresetRules, { sessionId: "s", turnId: 1 });
    expect(band).toBe("REQUIRE");
    const a = actions.find((x) => x.ruleId === "clarify-deictic");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("inject_nudge");
    expect(a!.textRef).toBe("templates/ask-one-question.md");
    expect(a!.text).toMatch(/Ask ONE targeted question/);
    expect(a!.text!.length).toBeLessThanOrEqual(500);
    expect(a!.enforcement.codex).toBe("anchor-nudge");
  });

  it("does not fire when an antecedent exists in the last 3 turns", () => {
    const { band, facts } = classify("fix it", { deicticAntecedentInLast3: true });
    const actions = evaluate(band, facts, allPresetRules, { sessionId: "s", turnId: 1 });
    expect(actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });

  it("does not fire for a long prompt (len_lt 8)", () => {
    const { band, facts } = classify("fix it carefully across every module right now", { deicticAntecedentInLast3: false });
    expect(actionsFor(band, facts).some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });

  it("dedupes once per session via ledger history", () => {
    const history = [{ session: "s", rule_id: "clarify-deictic" }] as never[];
    const emitted = emittedFromHistory(history as never);
    const { band, facts } = classify("fix it", { deicticAntecedentInLast3: false });
    const actions = evaluate(band, { ...facts, sessionHistory: history as never } as never, allPresetRules, { sessionId: "s", turnId: 2, emitted });
    expect(actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });
});

describe("UC-2 (opt-in artifacts preset) — structured feature analysis", () => {
  it("full flow: analyze intent + structured output fires the html-report nudge", () => {
    const { band, facts } = classify("analyze rate limiting tradeoffs", {
      artifactHasStructuredAnalysis: true,
      artifactMissingHtml: true,
    });
    const actions = evaluate(band, facts, allPresetRules, { sessionId: "s", turnId: 1 });
    const a = actions.find((x) => x.ruleId === "feature-report");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("inject_nudge");
    expect(a!.textRef).toBe("templates/html-report.md");
  });

  it("design intent is also covered", () => {
    const { band, facts } = classify("design the schema", { artifactHasStructuredAnalysis: true });
    expect(evaluate(band, facts, allPresetRules).some((a) => a.ruleId === "feature-report")).toBe(true);
  });

  it("does not fire when the artifact fact is unknown (fail-open)", () => {
    const { band, facts } = classify("review the parser");
    expect(evaluate(band, facts, allPresetRules).some((a) => a.ruleId === "feature-report")).toBe(false);
  });
});

describe("UC-2a (opt-in spec-driven preset) — spec preflight reminder", () => {
  it.each(["implement a spec check", "add a validation rule", "fix the parser bug"])(
    "reminds before code changes in spec-enabled repos for: %s",
    (prompt) => {
      const out = runTurn({ prompt, host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules: allPresetRules });
      expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(true);
    },
  );

  it("supports Italian verbs when locale `it` is explicitly enabled", () => {
    const out = runTurn(
      { prompt: "correggi il bug nel parser", host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } },
      { rules: allPresetRules, locales: ["en", "it"] },
    );
    expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(true);
  });

  it("does not emit spec-preflight in repositories without docs/specs", () => {
    const missing = runTurn({ prompt: "fix the parser bug", host: "codex", session: "s", turnId: 1, facts: { specsPresent: false } }, { rules: allPresetRules });
    expect(missing.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
    const unknown = runTurn({ prompt: "fix the parser bug", host: "codex", session: "s", turnId: 1 }, { rules: allPresetRules });
    expect(unknown.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });

  it("does not emit an implementation reminder for a review-only prompt", () => {
    const out = runTurn({ prompt: "review the parser contract", host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules: allPresetRules });
    expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });

  it("does not emit a prompt preflight reminder during a Codex stop check", () => {
    const out = runTurn({ event: "stop", prompt: "add caching", host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules: allPresetRules });
    expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });
});

describe("UC-3 (opt-in spec-driven preset) — substantive change spec-sync", () => {
  const facts = baseFacts({
    touchedPaths: ["src/core/policy.ts"],
    sourceTouched: true,
    substantive: true,
    specsPresent: true,
    specUntouched: true,
    srcChangedWithoutSpec: true,
  });

  it("does not block repositories without specs", () => {
    const noSpecs = baseFacts({
      touchedPaths: ["src/core/policy.ts"],
      sourceTouched: true,
      substantive: true,
      specsPresent: false,
      specUntouched: false,
      srcChangedWithoutSpec: false,
    });
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching", stop_hook_active: false },
      { rules: allPresetRules, collect: () => noSpecs as never, stopContinuations: 0, budgets: { maxContinuations: 1 } },
    );
    expect(out.kind).toBe("pass");
  });

  it("full flow on codex: runTurn stop path yields a block with workspace-neutral spec reason", () => {
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching to the parser", stop_hook_active: false },
      { rules: allPresetRules, collect: () => facts as never, stopContinuations: 0, budgets: { maxContinuations: 1 } },
    );
    expect(out.kind).toBe("block");
    if (out.kind === "block") {
      expect(out.reason).toMatch(/behavior specification/i);
      expect(out.reason).not.toContain("AGENTS.md");
    }
  });

  it("full flow on opencode: session.idle writes owed, next chat.message injects debt", () => {
    const rows: LedgerRecord[] = [];
    const owed: string[][] = [];
    const hooks = createHarriet({
      rules: allPresetRules,
      collect: () => facts as never,
      getOwed: () => owed[0] ?? [],
      sink: (r) => rows.push(r),
      onIdle: () => {
        owed.push(["Previous turn changed src/core without spec-sync."]);
      },
    });
    hooks.event({ event: { type: "session.idle", properties: { sessionID: "s" } } } as never);
    const out: ChatOutput = { parts: [{ type: "text", text: "add caching to the parser" }] };
    hooks["chat.message"]({ sessionID: "s" } as unknown as ChatInput, out);
    expect(out.parts.some((p) => p.text?.includes("Previous turn changed src/core without spec-sync"))).toBe(true);
    expect(out.parts[0]!.text).toBe("add caching to the parser");
    expect(rows.some((r) => r.action === "stop_veto")).toBe(true);
  });

  it("stop_veto budget: a second re-entry is dropped (band fails open)", () => {
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching", stop_hook_active: true },
      { rules: allPresetRules, collect: () => facts as never },
    );
    expect(out.kind).toBe("pass");
  });
});

describe("UC-4 — loop stagnation → budgeted escalation", () => {
  it("tallies failure signatures; the 3rd identical failure denies Bash even with bypassPermissions", () => {
    const ledgerLines = [
      JSON.stringify({ ts: "t1", host: "codex", session: "s", event: "failure", band: "PASS", action: "failure", bytes_injected: 0, tool: "Bash", signature: "make test:1" }),
      JSON.stringify({ ts: "t2", host: "codex", session: "s", event: "failure", band: "PASS", action: "failure", bytes_injected: 0, tool: "Bash", signature: "make test:1" }),
      JSON.stringify({ ts: "t3", host: "codex", session: "s", event: "failure", band: "PASS", action: "failure", bytes_injected: 0, tool: "Bash", signature: "make test:1" }),
    ].join("\n") + "\n";
    const io: LedgerIo = {
      existsSync: () => true,
      mkdirSync: () => {},
      appendFileSync: () => {},
      readFileSync: () => ledgerLines,
    };
    const out = collectTurnFacts({ cwd: "/repo", ledgerPath: "/ledger.jsonl", sessionId: "s", io: io as never });
    expect(out.sameFailureCount).toBe(3);
    const actions = evaluateTool(
      { tool: "Bash", args: { command: "make test" }, permission_mode: "bypassPermissions", sameFailureCount: out.sameFailureCount },
      defaultRules,
      { sessionId: "s", turnId: 1 },
    );
    const a = actions.find((x) => x.ruleId === "loop-break");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("gate_deny");
    expect(a!.reason).toMatch(/3x identical failure/);
  });

  it("does not deny below the threshold", () => {
    const actions = evaluateTool({ tool: "Bash", args: { command: "make test" }, sameFailureCount: 2 }, defaultRules, { sessionId: "s", turnId: 1 });
    expect(actions.some((a) => a.ruleId === "loop-break")).toBe(false);
  });
});

describe("UC-5 — safety gate preset", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["rm -rf data dir", { command: "rm -rf /var/data" }, "deny-destructive-shell"],
    ["rm -fr data dir", { command: "rm -fr /var/data" }, "deny-destructive-shell"],
    ["docker compose down -v", { command: "docker compose down -v" }, "deny-destructive-shell"],
    ["cat .env into context", { command: "cat .env" }, "deny-env-read"],
    ["head .env.prod into context", { command: "head -n 5 .env.prod" }, "deny-env-read"],
    ["read .env file", { path: "config/.env" }, "deny-env-read-tool"],
  ];
  for (const [label, args, rule] of cases) {
    it(`${label} is denied by ${rule}`, () => {
      const tool = args.path !== undefined ? "Read" : "Bash";
      const a = evaluateTool({ tool, args }, defaultRules, { sessionId: "s", turnId: 1 }).find((x) => x.ruleId === rule);
      expect(a).toBeDefined();
      expect(a!.kind).toBe("gate_deny");
    });
  }

  it("bypassPermissions suppresses bypassable safety rules unless allow_bypass_permissions is false", () => {
    const actions = evaluateTool(
      { tool: "Bash", args: { command: "rm -rf /var/data" }, permission_mode: "bypassPermissions" },
      defaultRules,
      { sessionId: "s", turnId: 1 },
    );
    expect(actions.some((a) => a.ruleId === "deny-destructive-shell")).toBe(false);
  });

  it("a benign command is not blocked", () => {
    expect(evaluateTool({ tool: "Bash", args: { command: "make test" } }, defaultRules).length).toBe(0);
  });

  it("blocks an actual force push but ignores the phrase quoted inside a script", () => {
    const actual = evaluateTool({ tool: "Bash", args: { command: "git push origin --force" } }, defaultRules);
    expect(actual.some((a) => a.ruleId === "deny-force-push")).toBe(true);

    const mentioned = evaluateTool({
      tool: "Bash",
      args: { command: "python3 -c \"print('git push --force')\"" },
    }, defaultRules);
    expect(mentioned.some((a) => a.ruleId === "deny-force-push")).toBe(false);
  });

  it("blocks a force push after a shell command separator", () => {
    const actions = evaluateTool({ tool: "Bash", args: { command: "echo ready && git push -f" } }, defaultRules);
    expect(actions.some((a) => a.ruleId === "deny-force-push")).toBe(true);
  });
});

describe("UC-6 — compaction survival of open obligations", () => {
  it("compileOpenState renders a bounded summary of open state from the ledger", () => {
    const rows: LedgerRecord[] = [
      { ts: "t1", host: "codex", session: "s", event: "turn", rule_id: "spec-sync", band: "GATE", action: "stop_veto", bytes_injected: 0 },
      { ts: "t2", host: "codex", session: "s", event: "failure", band: "PASS", action: "failure", bytes_injected: 0, signature: "make test:1" },
      { ts: "t3", host: "codex", session: "s", event: "tool_result", band: "PASS", action: "tool_result", bytes_injected: 0, tool: "src/core/policy.ts" },
    ];
    const text = compileOpenState(rows, { session: "s", limit: 2500 });
    expect(text).toMatch(/active task: spec-sync update pending/);
    expect(text).toMatch(/files in flight: src\/core\/policy.ts/);
    expect(text.length).toBeLessThanOrEqual(2500);
  });

  it("owedFromLedger surfaces unresolved obligations per session", () => {
    const rows: LedgerRecord[] = [
      { ts: "t1", host: "codex", session: "s", event: "turn", rule_id: "spec-sync", band: "GATE", action: "stop_veto", bytes_injected: 0 },
      { ts: "t2", host: "codex", session: "other", event: "turn", rule_id: "spec-sync", band: "GATE", action: "stop_veto", bytes_injected: 0 },
    ];
    expect(owedFromLedger(rows, "s")).toEqual(["spec-sync"]);
    expect(owedFromLedger(rows, "nobody")).toEqual([]);
  });

  it("codex post_compact re-injects the open state via openState", () => {
    const out = handleCodexEvent(
      "post_compact",
      { session_id: "s" },
      { rules: defaultRules, collect: () => ({}) as never, openState: () => "active task: spec-sync update pending" },
    );
    expect(out.kind).toBe("context");
    if (out.kind === "context") expect(out.text).toMatch(/pending/);
  });

  it("codex post_compact passes when there is nothing open", () => {
    const out = handleCodexEvent("post_compact", { session_id: "s" }, { rules: defaultRules, collect: () => ({}) as never, openState: () => undefined });
    expect(out.kind).toBe("pass");
  });
});

describe("E5 — injection pollution & drift (G-5)", () => {
  it("nudges are session-capped on bytes; over-budget nudges are dropped", () => {
    const over = runTurn(
      {
        prompt: "fix it",
        host: "codex",
        session: "s",
        turnId: 1,
        facts: { deicticAntecedentInLast3: false, sessionHistory: [{ event: "turn", action: "inject_nudge", bytes_injected: 480 }] as never[] },
      },
      { rules: allPresetRules, budgets: { nudgeBytes: 500 } },
    );
    expect(over.actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
    expect(over.rows.some((r) => r.action === "pass")).toBe(true);

    const under = runTurn(
      {
        prompt: "fix it",
        host: "codex",
        session: "s",
        turnId: 2,
        facts: { deicticAntecedentInLast3: false, sessionHistory: [{ event: "turn", action: "inject_nudge", bytes_injected: 100 }] as never[] },
      },
      { rules: allPresetRules, budgets: { nudgeBytes: 500 } },
    );
    expect(under.actions.some((a) => a.ruleId === "clarify-deictic")).toBe(true);
  });

  it("every injection carries a [harriet:<rule>] prefix tag", () => {
    const out = handleCodexEvent(
      "prompt",
      { prompt: "fix it", session_id: "s" },
      { rules: allPresetRules, collect: () => ({ deicticAntecedentInLast3: false }) as never },
    );
    expect(out.kind).toBe("context");
    if (out.kind === "context") {
      expect(out.text).toMatch(/^\[harriet:clarify-deictic\]/);
      expect(out.text.match(/\[harriet:/g)!.length).toBe(1);
    }
  });
});

function actionsFor(band: string, facts: Parameters<typeof evaluate>[1]) {
  return evaluate(band as never, facts, allPresetRules, { sessionId: "s", turnId: 1 });
}
