import { describe, it, expect } from "vitest";
import {
  classify,
  classifyOpen,
  runStage2Budgeted,
  type ClassificationResult,
  type FactInput,
} from "./triage.js";

const f = (over: FactInput = {}): FactInput => ({ ...over });

describe("triage.classify (pure, no I/O)", () => {
  it("with no collected facts, derives prompt facts and keeps repo/session facts unknown", () => {
    const r = classify("hello");
    expect(r.band).toBe("PASS");
    expect(r.facts.promptTokenCount).toBe(1);
    expect(r.facts.verbClass).toBeNull();
    expect(r.facts.hasDeictic).toBe(false);
    expect(r.facts.deicticAntecedentInLast3).toBeNull();
    expect(r.facts.diffSize).toBeNull();
    expect(r.facts.touchedPaths).toBeNull();
    expect(r.facts.specTouched).toBeNull();
    expect(r.facts.specUntouched).toBeNull();
    expect(r.facts.sameFailureCount).toBeNull();
    expect(r.facts.editsSinceTest).toBeNull();
    expect(r.facts.artifactHasStructuredAnalysis).toBeNull();
    expect(r.facts.artifactMissingHtml).toBeNull();
    expect(r.facts.srcChangedWithoutSpec).toBeNull();
    expect(r.facts.substantive).toBeNull();
    expect(r.facts.sessionHistory).toEqual([]);
  });

  describe("verb / intent detection", () => {
    const cases: [string, string][] = [
      ["fix the timeout", "fix"],
      ["bug fixing for the timeout", "fix"],
      ["correggi il bug nel timeout", "fix"],
      ["sistema il bug nel parser", "fix"],
      ["refactor the parser", "fix"],
      ["implement a policy gate", "implement"],
      ["implementa un controllo sulle spec", "implement"],
      ["add a new tool", "add"],
      ["aggiungi un controllo per le spec", "add"],
      ["review this diff", "review"],
      ["analyze the rate limiting tradeoff", "analyze"],
      ["design the schema", "design"],
    ];
    for (const [prompt, intent] of cases) {
      it(`classifies "${prompt}" as ${intent}`, () => {
        expect(classify(prompt).facts.verbClass).toBe(intent);
      });
    }
    it("returns null intent for unrecognized verbs", () => {
      expect(classify("ciao come stai").facts.verbClass).toBeNull();
    });
  });

  describe("token count", () => {
    it("empty prompt yields 1", () => expect(classify("").facts.promptTokenCount).toBe(1));
    it("counts roughly length/4", () => {
      const r = classify("a".repeat(40)).facts.promptTokenCount;
      expect(r).toBe(10);
    });
  });

  describe("deictic detection", () => {
    it("flags standalone English deictics", () => {
      expect(classify("does it work").facts.hasDeictic).toBe(true);
    });
    it("does not treat 'it' inside 'timeout' as a deictic", () => {
      expect(classify("check the timeout").facts.hasDeictic).toBe(false);
    });
    it("flags Italian clitic imperatives", () => {
      expect(classify("sistemalo").facts.hasDeictic).toBe(true);
      expect(classify("correggilo").facts.hasDeictic).toBe(true);
      expect(classify("fallo").facts.hasDeictic).toBe(true);
    });
    it("no deictic for a clear referent", () => {
      expect(classify("change the README title").facts.hasDeictic).toBe(false);
    });
  });

  describe("band: REQUIRE", () => {
    it("fires for short deictic with no known antecedent", () => {
      const r = classify("sistemalo", f({ deicticAntecedentInLast3: false }));
      expect(r.band).toBe("REQUIRE");
      expect(r.risk).toBe("medium");
    });
    it("does NOT fire when an antecedent is present", () => {
      expect(classify("sistemalo", f({ deicticAntecedentInLast3: true })).band).not.toBe("REQUIRE");
    });
    it("does NOT fire for a long prompt", () => {
      const long = "sistemalo per favore quando puoi in tutti i modi possibili grazie";
      expect(classify(long, f({ deicticAntecedentInLast3: false })).band).not.toBe("REQUIRE");
    });
  });

  describe("band: NUDGE", () => {
    it("fires when structured analysis artifact exists and HTML is missing (both known)", () => {
      const r = classify("analyze rate limiting tradeoffs", f({
        artifactHasStructuredAnalysis: true,
        artifactMissingHtml: true,
      }));
      expect(r.band).toBe("NUDGE");
      expect(r.risk).toBe("medium");
    });
    it("does NOT fire when HTML artifact is present", () => {
      expect(classify("analyze rate limiting", f({
        artifactHasStructuredAnalysis: true,
        artifactMissingHtml: false,
      })).band).not.toBe("NUDGE");
    });
    it("does NOT fire when artifact facts are unknown", () => {
      expect(classify("analyze rate limiting").band).not.toBe("NUDGE");
    });
  });

  describe("band: GATE", () => {
    it("fires for a substantive src change without a spec update", () => {
      const r = classify("add caching", f({
        srcChangedWithoutSpec: true,
        substantive: true,
      }));
      expect(r.band).toBe("GATE");
      expect(r.intent).toBe("add");
      expect(r.risk).toBe("high");
    });
    it("does NOT fire for a trivial (non-substantive) src change", () => {
      expect(classify("add caching", f({ srcChangedWithoutSpec: true, substantive: false })).band).not.toBe("GATE");
    });
    it("does NOT fire when the change is not flagged substantive-src-without-spec", () => {
      expect(classify("add caching", f({ srcChangedWithoutSpec: false, substantive: true })).band).not.toBe("GATE");
    });
    it("does NOT fire when substance is unknown (fail-open)", () => {
      expect(classify("add caching", f({ srcChangedWithoutSpec: true, substantive: null })).band).not.toBe("GATE");
    });
  });

  describe("band: PASS (fail-open default)", () => {
    it("unknown repo facts never escalate to GATE", () => {
      expect(classify("add a handler").band).toBe("PASS");
    });
    it("plain greeting stays PASS", () => {
      expect(classify("ciao").band).toBe("PASS");
    });
  });

  it("priority: GATE wins over REQUIRE and NUDGE", () => {
    const r = classify("sistemalo analyze", f({
      deicticAntecedentInLast3: false,
      artifactHasStructuredAnalysis: true,
      artifactMissingHtml: true,
      srcChangedWithoutSpec: true,
      substantive: true,
    }));
    expect(r.band).toBe("GATE");
  });

  it("does not mutate the provided facts object", () => {
    const input: FactInput = { substantive: true, srcChangedWithoutSpec: true };
    const snapshot = JSON.stringify(input);
    classify("add thing", input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it("returns the documented result shape", () => {
    const r: ClassificationResult = classify("ciao");
    expect(Object.keys(r).sort()).toEqual(["band", "confidence", "facts", "intent", "risk"]);
  });
});

describe("triage.confidence — G-2", () => {
  it("explicit English deictic yields high confidence", () => {
    expect(classify("fix it", { deicticAntecedentInLast3: false }).confidence).toBe("high");
  });
  it("whitelist clitic yields high confidence", () => {
    expect(classify("fallo", { deicticAntecedentInLast3: false }).confidence).toBe("high");
  });
  it("suffix-only Italian clitic yields low confidence", () => {
    expect(classify("sistemalo", { deicticAntecedentInLast3: false }).confidence).toBe("low");
  });
  it("NUDGE from artifact facts yields high confidence", () => {
    expect(classify("analyze limits", { artifactHasStructuredAnalysis: true, artifactMissingHtml: true }).confidence).toBe("high");
  });
  it("PASS and GATE always high", () => {
    expect(classify("ciao").confidence).toBe("high");
    expect(classify("add caching", { srcChangedWithoutSpec: true, substantive: true }).confidence).toBe("high");
  });
});

describe("triage.classifyOpen — fail-open (G-2)", () => {
  it("low-confidence band collapses to PASS when failure-mode band is listed", () => {
    const r = classifyOpen("sistemalo", { deicticAntecedentInLast3: false }, { failOpenBands: ["NUDGE", "REQUIRE"] });
    expect(r.band).toBe("PASS");
    expect(r.confidence).toBe("low");
  });
  it("low-confidence REQUIRE is not collapsed by default (fail-closed: clarification has near-zero cost)", () => {
    const r = classifyOpen("sistemalo", { deicticAntecedentInLast3: false });
    expect(r.band).toBe("REQUIRE");
    expect(r.confidence).toBe("low");
  });
  it("high-confidence bands are never collapsed", () => {
    const r = classifyOpen("fix it", { deicticAntecedentInLast3: false });
    expect(r.band).toBe("REQUIRE");
    expect(r.confidence).toBe("high");
  });
  it("deterministic NUDGE stays NUDGE (artifact facts are hard, not heuristic)", () => {
    const r = classifyOpen("analyze rate limiting", { artifactHasStructuredAnalysis: true, artifactMissingHtml: true });
    expect(r.band).toBe("NUDGE");
    expect(r.confidence).toBe("high");
  });
  it("a plugged stage-2 resolver arbitrates a low-confidence REQUIRE", () => {
    const refused = classifyOpen("sistemalo", { deicticAntecedentInLast3: false }, { stage2: () => false });
    expect(refused.band).toBe("PASS");
    const confirmed = classifyOpen("sistemalo", { deicticAntecedentInLast3: false }, { stage2: () => true });
    expect(confirmed.band).toBe("REQUIRE");
    expect(confirmed.confidence).toBe("high");
  });
});

describe("triage.runStage2Budgeted — stage-2 seam", () => {
  it("returns null when no classifier provided", async () => {
    const res = await runStage2Budgeted(undefined, { prompt: "x", band: "REQUIRE", facts: classify("x").facts });
    expect(res).toEqual({ decision: null, attempts: 0, timedOut: false });
  });
  it("calls classifier once and returns the decision", async () => {
    const classifier = () => true;
    const res = await runStage2Budgeted(classifier, { prompt: "x", band: "REQUIRE", facts: classify("x").facts });
    expect(res).toEqual({ decision: true, attempts: 1, timedOut: false });
  });
  it("returns null on throw (fail-open)", async () => {
    const classifier = () => { throw new Error("fail"); };
    const res = await runStage2Budgeted(classifier, { prompt: "x", band: "REQUIRE", facts: classify("x").facts });
    expect(res).toEqual({ decision: null, attempts: 1, timedOut: true });
  });
});
