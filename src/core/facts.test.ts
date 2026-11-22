import { describe, it, expect } from "vitest";
import { collectTurnFacts, parsePorcelainZ, parseNumstat, matchGlob, type Io } from "./facts.js";

const fakeIo = (over: Partial<Io> = {}): Io => ({
  execSync: () => "",
  existsSync: () => false,
  readFileSync: () => "",
  ...over,
});

describe("facts helpers", () => {
  it("parsePorcelainZ handles unmodified/renamed/untracked and spaces", () => {
    const out = " M src/a.ts\u0000R  new name.ts\u0000old name.ts\u0000?? docs/specs/SPEC-1.md\u0000";
    expect(parsePorcelainZ(out)).toEqual([
      { status: " M", path: "src/a.ts" },
      { status: "R ", path: "new name.ts" },
      { status: "??", path: "docs/specs/SPEC-1.md" },
    ]);
  });

  it("parseNumstat sums added+deleted and skips binary '-'", () => {
    expect(parseNumstat("10\t2\tsrc/a.ts\n-\t-\timg.png\n")).toBe(12);
  });

  it("matchGlob honors single-segment * and cross-segment **", () => {
    expect(matchGlob("docs/specs/SPEC-005.md", "docs/specs/**")).toBe(true);
    expect(matchGlob("docs/specs/nested/SPEC.md", "docs/specs/*")).toBe(false);
    expect(matchGlob("docs/specs/SPEC.md", "docs/specs/*")).toBe(true);
    expect(matchGlob("src/a.ts", "docs/specs/**")).toBe(false);
  });
});

describe("collectTurnFacts", () => {
  const git = (porcelain: string, diff = "", cached = "") =>
    fakeIo({
      execSync: (cmd) => {
        if (cmd.includes("status")) return Buffer.from(porcelain);
        if (cmd.includes("--cached")) return Buffer.from(cached);
        if (cmd.includes("diff")) return Buffer.from(diff);
        return Buffer.from("");
      },
    });

  it("computes touchedPaths, diffSize, sourceTouched, and spec/src flags", () => {
    const facts = collectTurnFacts({
      prompt: "add a handler",
      io: git(" M src/a.ts\u0000", "10\t2\tsrc/a.ts\n", ""),
      substantiveThreshold: 10,
    });
    expect(facts.touchedPaths).toEqual(["src/a.ts"]);
    expect(facts.diffSize).toBe(12);
    expect(facts.sourceTouched).toBe(true);
    expect(facts.specTouched).toBe(false);
    expect(facts.specUntouched).toBe(true);
    expect(facts.srcChangedWithoutSpec).toBe(true);
    expect(facts.substantive).toBe(true);
  });

  it("respects custom paths.source, paths.tests, and paths.specs", () => {
    const facts = collectTurnFacts({
      cwd: "/go-repo",
      paths: {
        source: ["cmd/**", "internal/**"],
        tests: ["**/*_test.go"],
        specs: ["specs/**"],
      },
      io: fakeIo({
        execSync: (cmd) => {
          if (cmd.includes("status")) return Buffer.from(" M cmd/app/main.go\u0000");
          if (cmd.includes("--cached")) return Buffer.from("");
          return Buffer.from("30\t0\tcmd/app/main.go\n");
        },
        existsSync: (p) => p === "/go-repo/specs",
      }),
      substantiveThreshold: 10,
    });
    expect(facts.sourceTouched).toBe(true);
    expect(facts.specsPresent).toBe(true);
    expect(facts.testsUntouched).toBe(true);
    expect(facts.srcChangedWithoutSpec).toBe(true);
  });

  it("marks spec touched and clears src-without-spec when a spec file changed", () => {
    const facts = collectTurnFacts({
      prompt: "x",
      io: git(" M docs/specs/SPEC-015.md\u0000 M src/a.ts\u0000", "30\t0\tsrc/a.ts\n"),
      substantiveThreshold: 10,
    });
    expect(facts.specTouched).toBe(true);
    expect(facts.srcChangedWithoutSpec).toBe(false);
  });

  it("treats an untracked new src file as substantive even with zero diff lines", () => {
    const facts = collectTurnFacts({
      prompt: "x",
      io: git("?? src/brand-new.ts\u0000", "", ""),
      substantiveThreshold: 20,
    });
    expect(facts.substantive).toBe(true);
    expect(facts.srcChangedWithoutSpec).toBe(true);
  });

  it("non-substantive when below threshold and no untracked source", () => {
    const facts = collectTurnFacts({
      prompt: "x",
      io: git(" M src/a.ts\u0000", "3\t1\tsrc/a.ts\n"),
      substantiveThreshold: 20,
    });
    expect(facts.substantive).toBe(false);
  });

  it("unknown (null) not fabricated-clean when git fails", () => {
    const io = fakeIo({ execSync: () => { throw new Error("not a repo"); } });
    const facts = collectTurnFacts({ prompt: "x", io });
    expect(facts.diffSize).toBeNull();
    expect(facts.touchedPaths).toBeNull();
    expect(facts.sourceTouched).toBeNull();
    expect(facts.specTouched).toBeNull();
    expect(facts.specUntouched).toBeNull();
    expect(facts.srcChangedWithoutSpec).toBeNull();
    expect(facts.substantive).toBeNull();
  });

  it("reads session history with isolation, validity and failure/edit counters", () => {
    const ledger = [
      JSON.stringify({ session: "s1", event: "tool_result", tool: "edit", signature: "e1" }),
      JSON.stringify({ session: "s1", event: "test_run", outcome: "pass" }),
      JSON.stringify({ session: "s1", event: "failure", signature: "boom" }),
      JSON.stringify({ session: "s1", event: "failure", signature: "boom" }),
      "not-json",
      JSON.stringify({ session: "s2", event: "failure", signature: "boom" }),
    ].join("\n");
    const io = fakeIo({ existsSync: () => true, readFileSync: () => ledger });
    const facts = collectTurnFacts({ prompt: "x", io, ledgerPath: "/l.jsonl", sessionId: "s1" });
    expect(facts.sessionHistory.every((r) => r.session === "s1" || r.session === undefined)).toBe(true);
    expect(facts.sameFailureCount).toBe(2);
    expect(facts.editsSinceTest).toBe(0);
  });

  it("resets trailing failure streak when a successful tool_result or passing test_run intervenes", () => {
    const ledger = [
      JSON.stringify({ session: "s1", event: "failure", signature: "tool failed" }),
      JSON.stringify({ session: "s1", event: "failure", signature: "tool failed" }),
      JSON.stringify({ session: "s1", event: "tool_result", tool: "edit" }),
      JSON.stringify({ session: "s1", event: "failure", signature: "tool failed" }),
    ].join("\n");
    const io = fakeIo({ existsSync: () => true, readFileSync: () => ledger });
    const afterOneNewFailure = collectTurnFacts({ prompt: "x", io, ledgerPath: "/l.jsonl", sessionId: "s1" });
    expect(afterOneNewFailure.sameFailureCount).toBe(1);

    const clearedBySuccess = [
      ledger,
      JSON.stringify({ session: "s1", event: "tool_result", tool: "bash" }),
    ].join("\n");
    const ioCleared = fakeIo({ existsSync: () => true, readFileSync: () => clearedBySuccess });
    expect(collectTurnFacts({ prompt: "x", io: ioCleared, ledgerPath: "/l.jsonl", sessionId: "s1" }).sameFailureCount).toBe(0);
  });

  it("skips git subprocesses when includeGit is false while preserving ledger and spec-dir facts", () => {
    let gitCalls = 0;
    const ledger = JSON.stringify({ session: "s1", event: "tool_result", tool: "edit" });
    const io = fakeIo({
      execSync: () => {
        gitCalls++;
        return "";
      },
      existsSync: (p) => p === "/l.jsonl" || p === "/repo/docs/specs",
      readFileSync: () => ledger,
    });
    const facts = collectTurnFacts({ cwd: "/repo", includeGit: false, io, ledgerPath: "/l.jsonl", sessionId: "s1" });
    expect(gitCalls).toBe(0);
    expect(facts.touchedPaths).toBeNull();
    expect(facts.specsPresent).toBe(true);
    expect(facts.editsSinceTest).toBe(1);
  });

  it("clears specUntouched and srcChangedWithoutSpec when cwd has no docs/specs directory", () => {
    const io = fakeIo({
      execSync: (cmd) => {
        if (cmd.includes("status")) return Buffer.from(" M src/a.ts\u0000");
        if (cmd.includes("--cached")) return Buffer.from("");
        return Buffer.from("30\t0\tsrc/a.ts\n");
      },
      existsSync: () => false,
    });
    const facts = collectTurnFacts({ cwd: "/repo-without-specs", io, substantiveThreshold: 10 });
    expect(facts.specsPresent).toBe(false);
    expect(facts.specUntouched).toBe(false);
    expect(facts.srcChangedWithoutSpec).toBe(false);
    expect(facts.substantive).toBe(true);
  });

  it("counts edits since the last passing test", () => {
    const ledger = [
      JSON.stringify({ session: "s1", event: "test_run", outcome: "pass" }),
      JSON.stringify({ session: "s1", event: "tool_result", tool: "edit" }),
      JSON.stringify({ session: "s1", event: "tool_result", tool: "write" }),
    ].join("\n");
    const io = fakeIo({ existsSync: () => true, readFileSync: () => ledger });
    const facts = collectTurnFacts({ prompt: "x", io, ledgerPath: "/l.jsonl", sessionId: "s1" });
    expect(facts.editsSinceTest).toBe(2);
  });

  it("gates Italian completionClaim behind locale `it`", () => {
    const enDefault = collectTurnFacts({ io: fakeIo(), replyText: "tutto finito e risolto" });
    expect(enDefault.completionClaim).toBe(false);

    const withIt = collectTurnFacts({ io: fakeIo(), replyText: "tutto finito e risolto", locales: ["en", "it"] });
    expect(withIt.completionClaim).toBe(true);
  });

  it("empty/missing ledger yields empty history and null failure counters", () => {
    const io = fakeIo({ existsSync: () => false });
    const facts = collectTurnFacts({ prompt: "x", io, ledgerPath: "/nope.jsonl", sessionId: "s1" });
    expect(facts.sessionHistory).toEqual([]);
    expect(facts.sameFailureCount).toBeNull();
  });

  it("derives artifact fingerprints from observed reply text", () => {
    const facts = collectTurnFacts({
      prompt: "x",
      io: fakeIo(),
      replyText: "Here is a detailed analysis with tradeoffs and a rate-limiting design.",
    });
    expect(facts.artifactHasStructuredAnalysis).toBe(true);
    expect(facts.artifactMissingHtml).toBe(true);
  });

  it("HTML present in reply clears missing-html", () => {
    const facts = collectTurnFacts({
      prompt: "x",
      io: fakeIo(),
      replyText: "analysis of tradeoffs delivered as <html></html>",
    });
    expect(facts.artifactMissingHtml).toBe(false);
  });

  it("no reply text leaves artifact facts unknown", () => {
    const facts = collectTurnFacts({ prompt: "x", io: fakeIo() });
    expect(facts.artifactHasStructuredAnalysis).toBeNull();
    expect(facts.artifactMissingHtml).toBeNull();
  });

  it("detects an antecedent for a deictic from recent history referents", () => {
    const facts = collectTurnFacts({
      prompt: "fix it",
      io: fakeIo(),
      history: ["the src/core/policy.ts file is broken"],
    });
    expect(facts.deicticAntecedentInLast3).toBe(true);
  });

  it("no antecedent when history lacks the referent", () => {
    const facts = collectTurnFacts({ prompt: "fix it", io: fakeIo(), history: [] });
    expect(facts.deicticAntecedentInLast3).toBe(false);
  });
});
