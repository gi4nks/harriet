import { describe, it, expect } from "vitest";
import { ToolRegistry } from "./tool-registry.js";

describe("ToolRegistry", () => {
  it("registers and retrieves tools", () => {
    const reg = new ToolRegistry();
    reg.register({
      name: "search_flights",
      inputSchema: { type: "object", properties: { from: { type: "string" } }, required: ["from"] },
      outputSchema: { type: "object", properties: { flights: { type: "array" } } },
      produces: ["search_flights.flights"],
      enables: ["flight.booked"],
      idempotent: true,
      policyTags: [],
    });
    expect(reg.has("search_flights")).toBe(true);
    expect(reg.get("search_flights")?.name).toBe("search_flights");
  });

  it("throws when retrieving an unknown tool", () => {
    const reg = new ToolRegistry();
    expect(() => reg.get("nope")).toThrow(/unknown tool/);
  });
});
