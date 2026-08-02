import { describe, it, expect } from "vitest";
import { MemoryStore, retentionScore } from "./memory.js";

describe("MemoryStore", () => {
  it("stores and retrieves entries", () => {
    const m = new MemoryStore();
    m.put({ id: "m1", cls: "USER_FACT", content: "home airport is LAX", createdAt: 0, lastAccessedAt: 0 });
    expect(m.get("m1")?.content).toContain("LAX");
  });

  it("searches content by substring", () => {
    const m = new MemoryStore();
    m.put({ id: "m1", cls: "USER_FACT", content: "home airport is LAX", createdAt: 0, lastAccessedAt: 0 });
    m.put({ id: "m2", cls: "PREFERENCE", content: "likes four star hotels", createdAt: 0, lastAccessedAt: 0 });
    expect(m.search("hotel").map((e) => e.id)).toEqual(["m2"]);
  });
});

describe("retentionScore", () => {
  it("favors recent, relevant, explicit user facts", () => {
    const weights = { recency: 0.2, relevance: 0.3, importance: 0.2, constraint: 0.1, explicit: 0.2 };
    const now = 100;
    const recent = retentionScore({ id: "a", cls: "USER_FACT", content: "x", createdAt: 99, lastAccessedAt: 100 }, weights, now);
    const old = retentionScore({ id: "b", cls: "TOOL_RESULT", content: "x", createdAt: 1, lastAccessedAt: 1 }, weights, now);
    expect(recent).toBeGreaterThan(old);
  });
});
