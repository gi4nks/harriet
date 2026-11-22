import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Pure re-export barrel emits no runtime behavior to cover.
      exclude: [
        "src/**/*.test.ts",
        "src/index.ts",
      ],
      thresholds: { statements: 90, branches: 85, functions: 90, lines: 90 },
      all: true,
      reporter: ["text", "lcov", "html"],
    },
  },
});
