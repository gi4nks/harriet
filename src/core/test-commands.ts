export const DEFAULT_TEST_COMMAND_PATTERNS: readonly string[] = [
  "(?:^|[\\s;&|])(?:npm|pnpm|yarn|bun)\\s+(?:run\\s+)?test(?=$|[\\s;&|:]|\\/)",
  "(?:^|[\\s;&|])(?:npx|bunx|pnpm\\s+dlx)\\s+(?:vitest|jest|playwright)(?:\\s|$)",
  "(?:^|[\\s;&|])(?:(?:uv|poetry)\\s+run\\s+)?(?:pytest|nosetests)(?:\\s|$)",
  "(?:^|[\\s;&|])(?:go\\s+test|cargo\\s+test|deno\\s+test|bun\\s+test|dotnet\\s+test|mix\\s+test|ctest)(?:\\s|$)",
  "(?:^|[\\s;&|])(?:mvn|gradle|\\./gradlew)\\s+test(?:\\s|$)",
  "(?:^|[\\s;&|])(?:bundle\\s+exec\\s+)?rspec(?:\\s|$)",
  "(?:^|[\\s;&|])make\\s+(?:-C\\s+\\S+\\s+)?(?:[\\w.-]+[-_])?test(?:[-_:][\\w.-]+)?(?=$|[\\s;&|])",
];

/**
 * Determine whether a shell command executes a recognized test suite.
 * Invalid user-supplied regex patterns are skipped safely.
 */
export function isTestCommand(
  command: unknown,
  patterns: readonly string[] = DEFAULT_TEST_COMMAND_PATTERNS,
): command is string {
  if (typeof command !== "string" || !command.trim()) return false;
  for (const pattern of patterns) {
    try {
      if (new RegExp(pattern, "i").test(command)) return true;
    } catch {
      // Ignore malformed custom regex pattern at runtime; `harriet lint` flags it.
    }
  }
  return false;
}
