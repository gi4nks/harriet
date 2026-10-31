import { describe, it, expect } from "vitest";
import { parseRules, evaluate, evaluateTool, emittedFromHistory, lintRules } from "./policy.js";
import { classify } from "./triage.js";
import { DEFAULT_RULES_SOURCE } from "./defaults.js";
import { compileOpenState, owedFromLedger, type LedgerRecord } from "./ledger.js";
import type { LedgerIo } from "./ledger.js";
import { collectTurnFacts } from "./facts.js";
import { runTurn } from "./orchestrator.js";
import { createHarriet, type ChatInput, type ChatOutput } from "../adapters/opencode.js";
import { handleCodexEvent } from "../adapters/codex.js";

const { rules, errors } = parseRules(DEFAULT_RULES_SOURCE);
const clean = errors.length === 0;
const baseFacts = (over: Record<string, unknown> = {}) => ({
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
  ...over,
});

describe("Part D — default rules table", () => {
  it("parses and lints clean", () => {
    expect(clean).toBe(true);
    expect(lintRules(rules)).toEqual([]);
    expect(rules.map((r) => r.id)).toEqual(
      [
        "clarify-deictic", "feature-report", "spec-preflight", "spec-sync", "tests-sync", "test-after-edits",
        "completion-verification", "loop-break", "deny-secrets", "deny-env-read",
        "deny-env-read-tool", "deny-git-destructive", "deny-force-push", "dependency-review",
      ]
    );
  });
});

describe("UC-1 — deictic under-specified request → forced clarification", () => {
  it("full flow: classify to REQUIRE, rule fires inject_nudge with ask-one-question reference", () => {
    const { band, facts } = classify("sistemalo", { deicticAntecedentInLast3: false });
    const actions = evaluate(band, facts, rules, { sessionId: "s", turnId: 1 });
    expect(band).toBe("REQUIRE");
    const a = actions.find((x) => x.ruleId === "clarify-deictic");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("inject_nudge");
    expect(a!.textRef).toBe("templates/ask-one-question.md");
    expect(a!.text).toMatch(/Ask ONE targeted question/);
    expect(a!.text).not.toMatch(/omlx\.ts|omlx-agent\.ts/);
    expect(a!.text!.length).toBeLessThanOrEqual(500);
    expect(a!.enforcement.codex).toBe("anchor-nudge");
  });

  it("does not fire when an antecedent exists in the last 3 turns", () => {
    const { band, facts } = classify("sistemalo", { deicticAntecedentInLast3: true });
    const actions = evaluate(band, facts, rules, { sessionId: "s", turnId: 1 });
    expect(actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });

  it("does not fire for a long prompt (len_lt 8)", () => {
    const { band, facts } = classify("sistemalo please in every possible way now", { deicticAntecedentInLast3: false });
    expect(actionsFor(band, facts).some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });

  it("dedupes once per session via ledger history", () => {
    const history = [{ session: "s", rule_id: "clarify-deictic" }] as never[];
    const emitted = emittedFromHistory(history as never);
    const { band, facts } = classify("sistemalo", { deicticAntecedentInLast3: false });
    const actions = evaluate(band, { ...facts, sessionHistory: history as never } as never, rules, { sessionId: "s", turnId: 2, emitted });
    expect(actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
  });
});

describe("UC-2 — structured feature analysis → HTML report artifact", () => {
  it("full flow: analyze intent + structured output fires the html-report nudge", () => {
    const { band, facts } = classify("analyze rate limiting tradeoffs", {
      artifactHasStructuredAnalysis: true,
      artifactMissingHtml: true,
    });
    const actions = evaluate(band, facts, rules, { sessionId: "s", turnId: 1 });
    const a = actions.find((x) => x.ruleId === "feature-report");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("inject_nudge");
    expect(a!.textRef).toBe("templates/html-report.md");
  });
  it("design intent is also covered", () => {
    const { band, facts } = classify("design the schema", { artifactHasStructuredAnalysis: true });
    expect(evaluate(band, facts, rules).some((a) => a.ruleId === "feature-report")).toBe(true);
  });
  it("does not fire when the artifact fact is unknown (fail-open)", () => {
    const { band, facts } = classify("review the parser");
    expect(evaluate(band, facts, rules).some((a) => a.ruleId === "feature-report")).toBe(false);
  });
});

describe("UC-2a — implementation prompt → spec preflight reminder", () => {
  it.each(["implementa un controllo sulle spec", "aggiungi un controllo", "correggi il bug nel parser"])(
    "reminds before code changes in spec-enabled repos for: %s",
    (prompt) => {
      const out = runTurn({ prompt, host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules });
      expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(true);
    }
  );

  it("does not emit spec-preflight in repositories without docs/specs", () => {
    const missing = runTurn({ prompt: "correggi il bug nel parser", host: "codex", session: "s", turnId: 1, facts: { specsPresent: false } }, { rules });
    expect(missing.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
    const unknown = runTurn({ prompt: "correggi il bug nel parser", host: "codex", session: "s", turnId: 1 }, { rules });
    expect(unknown.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });

  it("does not emit an implementation reminder for a review-only prompt", () => {
    const out = runTurn({ prompt: "review the parser contract", host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules });
    expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });

  it("does not emit a prompt preflight reminder during a Codex stop check", () => {
    const out = runTurn({ event: "stop", prompt: "add caching", host: "codex", session: "s", turnId: 1, facts: { specsPresent: true } }, { rules });
    expect(out.actions.some((a) => a.ruleId === "spec-preflight")).toBe(false);
  });
});

describe("UC-3 — substantive src change → spec-sync stop veto", () => {
  const facts = baseFacts({
    touchedPaths: ["src/recovery/controller.ts"],
    substantive: true,
    specsPresent: true,
    specUntouched: true,
    srcChangedWithoutSpec: true,
  });

  it("does not block repositories without docs/specs", () => {
    const noSpecs = baseFacts({
      touchedPaths: ["src/recovery/controller.ts"],
      substantive: true,
      specsPresent: false,
      specUntouched: false,
      srcChangedWithoutSpec: false,
    });
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching", stop_hook_active: false },
      { rules, collect: () => noSpecs as never, stopContinuations: 0, budgets: { maxContinuations: 1 } }
    );
    expect(out.kind).toBe("pass");
  });

  it("full flow on codex: runTurn stop path yields a block with the spec obligation reason", () => {
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching to the parser", stop_hook_active: false },
      { rules, collect: () => facts as never, stopContinuations: 0, budgets: { maxContinuations: 1 } }
    );
    expect(out.kind).toBe("block");
    if (out.kind === "block") expect(out.reason).toMatch(/relevant specification.*AGENTS\.md change log/i);
  });

  it("full flow on opencode: session.idle writes owed, next chat.message injects debt (append-only)", () => {
    const rows: LedgerRecord[] = [];
    let owed: string[][] = [];
    const hooks = createHarriet({
      rules,
      collect: () => facts as never,
      getOwed: () => owed[0] ?? [],
      sink: (r) => rows.push(r),
      onIdle: (_s) => {
        owed.push(["Previous turn changed src/recovery without spec-sync. Resolve first or say skip-owed explicitly."]);
      },
    });
    hooks.event({ event: { type: "session.idle", properties: { sessionID: "s" } } } as never);
    const out: ChatOutput = { parts: [{ type: "text", text: "add caching to the parser" }] };
    hooks["chat.message"]({ sessionID: "s" } as unknown as ChatInput, out);
    expect(out.parts.some((p) => p.text?.includes("Previous turn changed src/recovery without spec-sync"))).toBe(true);
    expect(out.parts[0]!.text).toBe("add caching to the parser");
    expect(rows.some((r) => r.action === "stop_veto")).toBe(true);
  });

  it("stop_veto budget: a second re-entry is dropped (band fails open)", () => {
    const out = handleCodexEvent(
      "stop",
      { session_id: "s", last_assistant_message: "add caching", stop_hook_active: true },
      { rules, collect: () => facts as never }
    );
    expect(out.kind).toBe("pass");
  });
});

describe("UC-4 — loop stagnation → budgeted escalation", () => {
  it("tallies failure signatures; the 3rd identical failure denies Bash", () => {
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
    const actions = evaluateTool({ tool: "Bash", args: { command: "make test" }, sameFailureCount: out.sameFailureCount }, rules, { sessionId: "s", turnId: 1 });
    const a = actions.find((x) => x.ruleId === "loop-break");
    expect(a).toBeDefined();
    expect(a!.kind).toBe("gate_deny");
    expect(a!.reason).toMatch(/3x identical failure/);
  });

  it("does not deny below the threshold", () => {
    const actions = evaluateTool({ tool: "Bash", args: { command: "make test" }, sameFailureCount: 2 }, rules, { sessionId: "s", turnId: 1 });
    expect(actions.some((a) => a.ruleId === "loop-break")).toBe(false);
  });
});

describe("UC-5 — secrets & prod safety gate", () => {
  const cases: [string, Record<string, unknown>, string][] = [
    ["rm -rf data dir", { command: "rm -rf /var/data" }, "deny-secrets"],
    ["docker-compose down -v", { command: "docker-compose down -v" }, "deny-secrets"],
    ["cat .env into context", { command: "cat .env" }, "deny-env-read"],
    ["read .env file", { path: "config/.env" }, "deny-env-read-tool"],
  ];
  for (const [label, args, rule] of cases) {
    it(`${label} is denied by ${rule}`, () => {
      const tool = args.path !== undefined ? "Read" : "Bash";
      const a = evaluateTool({ tool, args }, rules, { sessionId: "s", turnId: 1 }).find((x) => x.ruleId === rule);
      expect(a).toBeDefined();
      expect(a!.kind).toBe("gate_deny");
    });
  }
  it("bypassPermissions suppresses every deny-gate", () => {
    const actions = evaluateTool({ tool: "Bash", args: { command: "rm -rf /var/data" }, permission_mode: "bypassPermissions" }, rules, { sessionId: "s", turnId: 1 });
    expect(actions.some((a) => a.ruleId === "deny-secrets")).toBe(false);
  });
  it("a benign command is not blocked", () => {
    expect(evaluateTool({ tool: "Bash", args: { command: "make test" } }, rules).length).toBe(0);
  });
  it("blocks an actual force push but ignores the phrase quoted inside a script", () => {
    const actual = evaluateTool({ tool: "Bash", args: { command: "git push origin --force" } }, rules);
    expect(actual.some((a) => a.ruleId === "deny-force-push")).toBe(true);

    const mentioned = evaluateTool({
      tool: "Bash",
      args: { command: "python3 -c \"print('git push --force')\"" },
    }, rules);
    expect(mentioned.some((a) => a.ruleId === "deny-force-push")).toBe(false);
  });
  it("blocks a force push after a shell command separator", () => {
    const actions = evaluateTool({ tool: "Bash", args: { command: "echo ready && git push -f" } }, rules);
    expect(actions.some((a) => a.ruleId === "deny-force-push")).toBe(true);
  });
});

describe("UC-6 — compaction survival of open obligations", () => {
  it("compileOpenState renders a bounded summary of open state from the ledger", () => {
    const rows: LedgerRecord[] = [
      { ts: "t1", host: "codex", session: "s", event: "turn", rule_id: "spec-sync", band: "GATE", action: "stop_veto", bytes_injected: 0 },
      { ts: "t2", host: "codex", session: "s", event: "failure", rule_id: undefined, band: "PASS", action: "failure", bytes_injected: 0, signature: "make test:1" },
      { ts: "t3", host: "codex", session: "s", event: "tool_result", rule_id: undefined, band: "PASS", action: "tool_result", bytes_injected: 0, tool: "src/llm/omlx.ts" },
    ];
    const text = compileOpenState(rows, { session: "s", limit: 2500 });
    expect(text).toMatch(/active task: spec-sync update pending/);
    expect(text).toMatch(/files in flight: src\/llm\/omlx.ts/);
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
      { rules, collect: () => ({}) as never, openState: () => "active task: spec-sync update pending" }
    );
    expect(out.kind).toBe("context");
    if (out.kind === "context") expect(out.text).toMatch(/pending/);
  });

  it("codex post_compact passes when there is nothing open", () => {
    const out = handleCodexEvent("post_compact", { session_id: "s" }, { rules, collect: () => ({}) as never, openState: () => undefined });
    expect(out.kind).toBe("pass");
  });
});

describe("E5 — injection pollution & drift (G-5)", () => {
  it("nudges are session-capped on bytes; over-budget nudges are dropped", () => {
    const over = runTurn(
      {
        prompt: "sistemalo",
        host: "codex",
        session: "s",
        turnId: 1,
        facts: { deicticAntecedentInLast3: false, sessionHistory: [{ event: "turn", action: "inject_nudge", bytes_injected: 480 }] as never[] },
      },
      { rules, budgets: { nudgeBytes: 500 } }
    );
    expect(over.actions.some((a) => a.ruleId === "clarify-deictic")).toBe(false);
    expect(over.rows.some((r) => r.action === "pass")).toBe(true);

    const under = runTurn(
      {
        prompt: "sistemalo",
        host: "codex",
        session: "s",
        turnId: 2,
        facts: { deicticAntecedentInLast3: false, sessionHistory: [{ event: "turn", action: "inject_nudge", bytes_injected: 100 }] as never[] },
      },
      { rules, budgets: { nudgeBytes: 500 } }
    );
    expect(under.actions.some((a) => a.ruleId === "clarify-deictic")).toBe(true);
  });

  it("every injection carries exactly one [harness:<rule>] prefix tag", () => {
    const out = handleCodexEvent(
      "prompt",
      { prompt: "sistemalo", session_id: "s" },
      { rules, collect: () => ({ deicticAntecedentInLast3: false }) as never }
    );
    expect(out.kind).toBe("context");
    if (out.kind === "context") {
      expect(out.text).toMatch(/^\[harness:clarify-deictic\]/);
      expect(out.text.match(/\[harness:/g)!.length).toBe(1);
    }
  });
});

function actionsFor(band: string, facts: Parameters<typeof evaluate>[1]) {
  return evaluate(band as never, facts, rules, { sessionId: "s", turnId: 1 });
}
