import { describe, it, expect } from "vitest";
import { fromMissingInformation, validateUserResponse } from "./policy.js";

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
});
