export type Band = "PASS" | "NUDGE" | "REQUIRE" | "GATE";
export type Risk = "low" | "medium" | "high";
export type Confidence = "low" | "high";
export type TriageIntent =
  | "fix" | "implement" | "add" | "review" | "analyze" | "design" | "other" | null;

export interface LedgerRow {
  session?: string;
  event?: string;
  tool?: string;
  signature?: string;
  outcome?: string;
  rule_id?: string;
  action?: string;
  bytes_injected?: number;
}

export interface TurnFacts {
  promptTokenCount: number;
  verbClass: TriageIntent;
  hasDeictic: boolean;
  deicticAntecedentInLast3: boolean | null;
  diffSize: number | null;
  touchedPaths: string[] | null;
  specsPresent?: boolean | null;
  specTouched: boolean | null;
  specUntouched: boolean | null;
  testsTouched?: boolean | null;
  testsUntouched?: boolean | null;
  changeLogTouched?: boolean | null;
  changeLogUntouched?: boolean | null;
  sessionHistory: LedgerRow[];
  sameFailureCount: number | null;
  editsSinceTest: number | null;
  artifactHasStructuredAnalysis: boolean | null;
  artifactMissingHtml: boolean | null;
  completionClaim?: boolean | null;
  verificationMissing?: boolean | null;
  srcChangedWithoutSpec: boolean | null;
  substantive: boolean | null;
}

export type FactInput = Partial<TurnFacts>;

export interface ClassificationResult {
  intent: TriageIntent;
  risk: Risk;
  band: Band;
  confidence: Confidence;
  facts: TurnFacts;
}

const INTENT_PATTERNS: [TriageIntent, RegExp][] = [
  ["fix", /\b(fix|fixing|refactor|debug|debugging|optimi[sz]e|clean up|repair|correggi|correggere|sistema|sistemare|risolvi|risolvere|aggiusta|aggiustare)\b/i],
  ["implement", /\b(implement|implementa|implementare|build|realizza|realizzare)\b/i],
  ["add", /\b(add|introduce|extend|aggiungi|aggiungere|introduci|introdurre)\b/i],
  ["review", /\b(review|check|verify|validate|audit)\b/i],
  ["design", /\b(design|architect|schema)\b/i],
  ["analyze", /\b(analy[sz]e|evaluate|assess|examine|investigate|tradeoffs?|trade-?offs?)\b/i],
];

const ENGLISH_DEICTICS = /\b(this|it|that|these|those|they|them|there)\b/;
// Italian object-clitic imperatives (e.g. sistemalo, correggilo). Heuristic: see plan G-2.
const ITALIAN_CLITIC_SUFFIX = /\b[a-z]{5,}(alo|ela|eli|elo|ila|ile|ilo|olo|ula|ulo)\b/;
const ITALIAN_CLITIC_WORDS = new Set(["fallo", "falla", "falli", "falle", "dillo", "dilla"]);

export function countTokens(text: string): number {
  return Math.max(1, Math.floor(text.length / 4));
}

export function detectIntent(text: string): TriageIntent {
  for (const [intent, re] of INTENT_PATTERNS) {
    if (re.test(text)) return intent;
  }
  return null;
}

export function hasDeictic(text: string): boolean {
  if (ENGLISH_DEICTICS.test(text) || ITALIAN_CLITIC_SUFFIX.test(text)) return true;
  return text.toLowerCase().split(/\W+/).some((w) => ITALIAN_CLITIC_WORDS.has(w));
}

export type DeicticSignal = "explicit" | "suffix" | "none";

export function deicticSignal(text: string): DeicticSignal {
  if (ENGLISH_DEICTICS.test(text)) return "explicit";
  if (text.toLowerCase().split(/\W+/).some((w) => ITALIAN_CLITIC_WORDS.has(w))) return "explicit";
  if (ITALIAN_CLITIC_SUFFIX.test(text)) return "suffix";
  return "none";
}

const DEFAULTS: TurnFacts = {
  promptTokenCount: 0,
  verbClass: null,
  hasDeictic: false,
  deicticAntecedentInLast3: null,
  diffSize: null,
  touchedPaths: null,
  specsPresent: null,
  specTouched: null,
  specUntouched: null,
  testsTouched: null,
  testsUntouched: null,
  changeLogTouched: null,
  changeLogUntouched: null,
  sessionHistory: [],
  sameFailureCount: null,
  editsSinceTest: null,
  artifactHasStructuredAnalysis: null,
  artifactMissingHtml: null,
  completionClaim: null,
  verificationMissing: null,
  srcChangedWithoutSpec: null,
  substantive: null,
};

export function classify(prompt: string, input: FactInput = {}): ClassificationResult {
  const facts: TurnFacts = {
    ...DEFAULTS,
    sessionHistory: input.sessionHistory ?? [],
    ...input,
    promptTokenCount: countTokens(prompt),
    verbClass: detectIntent(prompt),
    hasDeictic: hasDeictic(prompt),
  };

  const requireHit =
    facts.hasDeictic && facts.deicticAntecedentInLast3 !== true && facts.promptTokenCount < 8;
  const nudgeHit =
    facts.artifactHasStructuredAnalysis === true && facts.artifactMissingHtml === true;
  const gateHit =
    facts.srcChangedWithoutSpec === true && facts.substantive === true;

  let band: Band;
  let risk: Risk;
  if (gateHit) {
    band = "GATE";
    risk = "high";
  } else if (requireHit) {
    band = "REQUIRE";
    risk = "medium";
  } else if (nudgeHit) {
    band = "NUDGE";
    risk = "medium";
  } else {
    band = "PASS";
    risk = "low";
  }

  const confidence: Confidence = scoreConfidence(band, prompt, facts);
  return { intent: facts.verbClass, risk, band, confidence, facts };
}

function scoreConfidence(band: Band, prompt: string, facts: TurnFacts): Confidence {
  if (band === "PASS" || band === "GATE") return "high";
  if (band === "NUDGE") {
    return facts.artifactHasStructuredAnalysis === true && facts.artifactMissingHtml === true
      ? "high"
      : "low";
  }
  return deicticSignal(prompt) === "explicit" ? "high" : "low";
}

export interface ClassifyOpenOptions {
  failOpenBands?: Band[];
  stage2?: Stage2Sync;
  stage2TimeoutMs?: number;
}

export type Stage2Sync = (prompt: string, band: Band, facts: TurnFacts) => boolean | null;

export function classifyOpen(prompt: string, input: FactInput = {}, opts: ClassifyOpenOptions = {}): ClassificationResult {
  const base = classify(prompt, input);
  if (base.confidence === "high") return base;
  const failOpenBands = opts.failOpenBands ?? ["NUDGE"];
  if (failOpenBands.includes(base.band)) {
    return { ...base, band: "PASS", risk: "low" };
  }
  if (opts.stage2) {
    const decision = opts.stage2(prompt, base.band, base.facts);
    if (decision === false || decision === null) {
      return { ...base, band: "PASS", risk: "low" };
    }
    if (decision === true) {
      return { ...base, confidence: "high" };
    }
  }
  return base;
}

export type Stage2Classifier = (prompt: string, band: Band, facts: TurnFacts) => boolean | null | Promise<boolean | null>;

export interface Stage2Budget {
  attempts: number;
  timeoutMs: number;
  failResult: boolean | null;
}

export function runStage2Budgeted(
  classifier: Stage2Classifier | undefined,
  event: { prompt: string; band: Band; facts: TurnFacts },
  opts: { timeoutMs?: number; maxAttempts?: number } = {}
): Promise<{ decision: boolean | null; attempts: number; timedOut: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 30000;
  const maxAttempts = opts.maxAttempts ?? 1;
  if (!classifier) return Promise.resolve({ decision: null, attempts: 0, timedOut: false });
  const attempt = async (): Promise<boolean | null> => {
    try {
      return await Promise.race([
        Promise.resolve(classifier(event.prompt, event.band, event.facts)),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stage2 timeout")), timeoutMs)),
      ]);
    } catch {
      return null;
    }
  };
  return (async () => {
    for (let i = 1; i <= maxAttempts; i++) {
      const result = await attempt();
      if (result !== null) return { decision: result, attempts: i, timedOut: false };
    }
    return { decision: null, attempts: maxAttempts, timedOut: true };
  })();
}
