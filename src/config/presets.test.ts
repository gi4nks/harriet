import { describe, it, expect } from "vitest";
import { ALL_PRESETS, DEFAULT_PRESETS, expandExtendsList, PRESETS, resolvePresetRules } from "./presets.js";

describe("config.presets", () => {
  it("uses safety + verification as neutral defaults without spec/clarify/artifacts", () => {
    expect(DEFAULT_PRESETS).toEqual(["safety", "verification"]);
    const resolved = resolvePresetRules(DEFAULT_PRESETS);
    expect(resolved.errors).toEqual([]);
    const ids = resolved.rules.map((r) => r.id);
    expect(ids).toContain("deny-destructive-shell");
    expect(ids).toContain("deny-force-push");
    expect(ids).toContain("loop-break");
    expect(ids).toContain("test-after-edits");
    expect(ids).not.toContain("spec-sync");
    expect(ids).not.toContain("spec-preflight");
    expect(ids).not.toContain("clarify-deictic");
    expect(ids).not.toContain("feature-report");
  });

  it("expands preset:, defaults, and all aliases", () => {
    expect(expandExtendsList(["preset:safety", "verification"])).toEqual({
      presets: ["safety", "verification"],
      errors: [],
    });
    expect(expandExtendsList(["defaults"])).toEqual({
      presets: ["safety", "verification"],
      errors: [],
    });
    expect(expandExtendsList(["all"]).presets).toEqual([...ALL_PRESETS]);
  });

  it("reports unknown preset names cleanly", () => {
    const out = expandExtendsList(["safety", "nonexistent"]);
    expect(out.presets).toEqual(["safety"]);
    expect(out.errors).toEqual(['unknown preset in extends: "nonexistent"']);
  });

  it("marks loop-break as non-bypassable even when permission_mode=bypassPermissions", () => {
    const loopRule = PRESETS.verification.find((r) => r.id === "loop-break");
    expect(loopRule?.allow_bypass_permissions).toBe(false);
  });

  it("exposes opt-in spec-driven, clarify, and artifacts presets with workspace-neutral text", () => {
    const specSync = PRESETS["spec-driven"].find((r) => r.id === "spec-sync");
    const specPreflight = PRESETS["spec-driven"].find((r) => r.id === "spec-preflight");
    expect(specSync?.then.reason).not.toContain("AGENTS.md");
    expect(specPreflight?.when.specs_present).toBe(true);
    expect(PRESETS.clarify.map((r) => r.id)).toEqual(["clarify-deictic"]);
    expect(PRESETS.artifacts.map((r) => r.id)).toEqual(["feature-report"]);
  });
});
