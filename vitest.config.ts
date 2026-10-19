import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // These files contain only TypeScript declarations or a public re-export
      // barrel; they emit no behavior that a runtime test can meaningfully cover.
      exclude: [
        "src/**/*.test.ts",
        "src/index.ts",
        "src/escalation/intent.ts",
        "src/tools/metadata.ts",
        "src/llm/proposal.ts",
      ],
      thresholds: { statements: 90, branches: 85, functions: 90, lines: 90 },
      all: true,
      reporter: ["text", "lcov", "html"],
    },
  },
});
