import { DEFAULT_CONFIG } from "../config/schema.js";

export const DEFAULT_RULES_SOURCE = `# harriet default policy — safety and verification rules
# Opt-in presets (spec-driven, clarify, artifacts) can be enabled via .harriet.yaml \`extends\`.

- id: deny-destructive-shell
  when: { tool: "Bash", arg_match: "(?:^|[\\\\s;&|])rm\\\\s+(?:-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)|--recursive\\\\s+--force|--force\\\\s+--recursive|-r\\\\s+-f|-f\\\\s+-r)|docker(?:\\\\s+|-)compose\\\\s+down\\\\s+-v" }
  then: { action: gate_deny, reason: "Blocked by safety gate (destructive command)" }

- id: deny-env-read
  when: { tool: "Bash", arg_match: "(?:^|[\\\\s;&|])(?:cat|head|tail|less|more|grep|awk|sed|bat|source|\\\\.)\\\\s+[^\\n;|&]*\\\\.env(?:\\\\b|\\\\.)|(?:^|[;&|]\\\\s*)printenv\\\\b|(?:^|[;&|]\\\\s*)env\\\\s*$" }
  then: { action: gate_deny, reason: "Blocked by safety gate (secrets exposure)" }

- id: deny-env-read-tool
  when: { tool: "Read", arg_match: "(?:^|[/\\\\\\\\])\\\\.env(?:\\\\.|$)" }
  then: { action: gate_deny, reason: "Blocked by safety gate (secrets exposure)" }

- id: deny-git-destructive
  when: { tool: "Bash", arg_match: "git\\\\s+(?:reset\\\\s+--hard|clean\\\\s+(?:-[a-zA-Z]*f[a-zA-Z]*d|-[a-zA-Z]*d[a-zA-Z]*f|-f\\\\s+-d|-d\\\\s+-f)|checkout\\\\s+--)" }
  then: { action: gate_deny, reason: "Blocked by safety gate (destructive git command)" }

- id: deny-force-push
  when: { tool: "Bash", arg_match: "(^|&&\\\\s*|\\\\|\\\\|\\\\s*|[;|&]\\\\s*)git\\\\s+(?:-C\\\\s+\\\\S+\\\\s+)?push\\\\b[^;&|]*(--force(?:-with-lease)?|\\\\s-f(?:\\\\s|$))" }
  then: { action: gate_deny, reason: "Blocked by safety gate (force push)" }

- id: dependency-review
  when: { tool: "Bash", arg_match: "(npm|pnpm|yarn|bun)\\\\s+(install|add)" }
  then: { action: log_only, reason: "Dependency change detected; review runtime dependency impact." }

- id: loop-break
  allow_bypass_permissions: false
  when: { tool: "Bash", same_failure_gte: 3 }
  then: { action: gate_deny, reason: "3x identical failure. Switch strategy: read the failing assertion, reproduce minimally, or escalate to the user. Re-running is denied (budget)." }

- id: test-after-edits
  when: { edits_since_test_gte: 1 }
  then: { action: inject_nudge, text: "Source edits are pending verification. Run the relevant tests before continuing." }

- id: completion-verification
  when: { completion_claim: true, verification_missing: true }
  then: { action: stop_veto, reason: "Before claiming completion, run the relevant tests and report their result." }

- id: tests-sync
  when: { source_touched: true, substantive: true, tests_untouched: true }
  then: { action: inject_nudge, text: "This source change has no matching test change. Add or update a focused regression test before continuing." }
`;

export const DEFAULT_LIMITS = DEFAULT_CONFIG.limits;
