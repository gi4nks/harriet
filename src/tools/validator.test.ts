import { describe, it, expect } from "vitest";
import { validateSchema } from "./validator.js";

describe("validateSchema", () => {
  const schema = {
    type: "object",
    properties: {
      from: { type: "string", enum: ["LAX", "SFO"] },
      pax: { type: "number" },
      tags: { type: "array", items: { type: "string" } },
    },
    required: ["from"],
    additionalProperties: false,
  };

  it("accepts a valid payload", () => {
    const r = validateSchema({ from: "LAX", pax: 2, tags: ["a"] }, schema);
    expect(r.ok).toBe(true);
  });

  it("reports missing required field", () => {
    const r = validateSchema({ pax: 2 }, schema);
    expect(r.ok).toBe(false);
    expect(r.violations[0]?.message).toMatch(/required/);
  });

  it("reports wrong type and enum violation", () => {
    const r = validateSchema({ from: "JFK", pax: "two" }, schema);
    expect(r.ok).toBe(false);
    expect(r.violations.some((v) => v.path === "from")).toBe(true);
    expect(r.violations.some((v) => v.path === "pax")).toBe(true);
  });

  it("rejects arrays when schema expects an object", () => {
    const r = validateSchema([], schema);
    expect(r.ok).toBe(false);
    expect(r.violations[0]?.message).toBe("type mismatch");
  });

  it("rejects unknown schema types instead of silently accepting them", () => {
    const r = validateSchema({ value: "x" }, {
      type: "object",
      properties: { value: { type: "typo-string" } },
    });
    expect(r.ok).toBe(false);
    expect(r.violations[0]?.message).toBe("type mismatch");
  });
});
