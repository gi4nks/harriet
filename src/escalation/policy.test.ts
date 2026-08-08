import { describe, it, expect } from "vitest";
import {
  fromMissingInformation, validateUserResponse,
  fromBudgetExhaustion, fromLoop, fromImpossible, fromNoAction, fromRecoveryReason,
} from "./policy.js";

describe("escalation policy", () => {
  it("builds a blocking QUESTION for missing info", () => {
    const intent = fromMissingInformation(
      [{ id: "departure", type: "select", required: true, options: ["LAX", "SFO"] }],
      { destination: "LAX" },
    );
    expect(intent.type).toBe("QUESTION");
    expect(intent.reason).toBe("MISSING_INFORMATION");
    expect(intent.blocking).toBe(true);
    expect(intent.knownValues.destination).toBe("LAX");
  });

  it("accepts a valid response", () => {
    const intent = fromMissingInformation(
      [{ id: "departure", type: "select", required: true, options: ["LAX", "SFO"] }],
      {},
    );
    const r = validateUserResponse(intent, { departure: "LAX" });
    expect(r.ok).toBe(true);
  });

  it("rejects a response with an unknown field", () => {
    const intent = fromMissingInformation([{ id: "departure", type: "text", required: true }], {});
    const r = validateUserResponse(intent, { invented_field: "x" });
    expect(r.ok).toBe(false);
  });

  it("builds structured intents for terminal escalations", () => {
    expect(fromBudgetExhaustion("budget exhausted").reason).toBe("BUDGET_EXHAUSTED");
    expect(fromLoop("loop detected").reason).toBe("LOOP");
    expect(fromImpossible("no compliant path").reason).toBe("IMPOSSIBLE");
    expect(fromNoAction("no actionable proposal").reason).toBe("NO_ACTION");
    for (const i of [fromBudgetExhaustion("b"), fromLoop("l"), fromNoAction("n")]) {
      expect(i.blocking).toBe(true);
      expect(i.type).toBe("QUESTION");
    }
  });

  it("maps recovery controller reasons to structured intents", () => {
    expect(fromRecoveryReason("loop detected: same failure signature repeated").reason).toBe("LOOP");
    expect(fromRecoveryReason("recovery budget exhausted").reason).toBe("BUDGET_EXHAUSTED");
    expect(fromRecoveryReason("budget exhausted").reason).toBe("BUDGET_EXHAUSTED");
    expect(fromRecoveryReason("no compliant path exists").reason).toBe("IMPOSSIBLE");
    expect(fromRecoveryReason("something unexpected").reason).toBe("AMBIGUITY");
  });
});
