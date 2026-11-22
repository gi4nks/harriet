import { describe, it, expect } from "vitest";
import { isTestCommand } from "./test-commands.js";

describe("core.test-commands", () => {
  it.each([
    "npm test",
    "pnpm run test -- --run",
    "yarn test",
    "bun test",
    "npx vitest run",
    "npx jest src/a.test.ts",
    "uv run pytest -q",
    "go test ./...",
    "cargo test",
    "dotnet test",
    "make frontend-test",
    "make -C sub test-unit",
    "bundle exec rspec",
  ])("recognizes test command: %s", (cmd) => {
    expect(isTestCommand(cmd)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "ls -la",
    "git status",
    "echo test",
    "npm install vitest",
  ])("ignores non-test command: %s", (cmd) => {
    expect(isTestCommand(cmd)).toBe(false);
  });

  it("handles undefined, custom pattern lists, and invalid custom regexes safely", () => {
    expect(isTestCommand(undefined)).toBe(false);
    expect(isTestCommand("custom-runner --check", ["[", "^custom-runner\\b"])).toBe(true);
    expect(isTestCommand("other-cmd", ["["])).toBe(false);
  });
});
