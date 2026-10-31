export const DEFAULT_RULES_SOURCE = `# harriet default policy — safety, verification and documentation rules
# Rules are decided, loaded and deduped by the harness (never by the model).

# UC-1 — deictic under-specified request → forced clarification
- id: clarify-deictic
  when: { band: ambiguous, len_lt: 8, has_deictic: true }
  then: { action: inject_nudge, text_ref: "templates/ask-one-question.md", text: "Ambiguous referent. Ask ONE targeted question naming the concrete candidate files or symbols in this workspace before editing. Do not assume." }

# UC-2 — structured feature analysis → HTML report artifact
- id: feature-report
  when: { intent: "analyze|design", structured_output: true }
  then: { action: inject_nudge, text_ref: "templates/html-report.md", text: "Structured analysis requested. Produce a tractable HTML report in docs/ (tradeoffs + decision record). see templates/html-report.md" }

# Before each recognized implementation request in a spec-enabled repo, inspect the matching behavior contract.
- id: spec-preflight
  when: { event: prompt, intent: "fix|implement|add", specs_present: true }
  then: { action: inject_nudge, dedupe_scope: none, text: "Before editing source, inspect docs/specs/SPEC-INDEX.md and the relevant contract. Update that spec or create one if missing; for an internal-only change, record 'Spec impact: none'. Complete this check before source edits." }

# UC-3 — substantive change → architecture/spec doc obligation
- id: spec-sync
  when: { touched: "src/**", substantive: true, spec_untouched: true, specs_present: true }
  then: { action: stop_veto, reason: "Update the relevant specification and the AGENTS.md change log, then stop." }

- id: tests-sync
  when: { touched: "src/**", substantive: true, tests_untouched: true }
  then: { action: inject_nudge, text: "This source change has no matching test change. Add or update a focused regression test before continuing." }

# Verification — source edits should be tested before the next completion claim.
- id: test-after-edits
  when: { edits_since_test_gte: 1 }
  then: { action: inject_nudge, text: "Source edits are pending verification. Run the relevant tests before continuing." }

- id: completion-verification
  when: { completion_claim: true, verification_missing: true }
  then: { action: stop_veto, reason: "Before claiming completion, run the relevant tests and report their result." }

# UC-4 — loop stagnation → budgeted escalation (sameFailureLimit = 3)
- id: loop-break
  when: { tool: "Bash", same_failure_gte: 3 }
  then: { action: gate_deny, reason: "3x identical failure. Switch strategy: read the failing assertion, reproduce minimally, or escalate to the user. Re-running is denied (budget)." }

# UC-5 — secrets & prod safety gate (regex deny-list)
- id: deny-secrets
  when: { tool: "Bash", arg_match: "rm\\s+-rf|docker-compose\\s+down\\s+-v" }
  then: { action: gate_deny, reason: "Blocked by safety gate (destructive command)" }
- id: deny-env-read
  when: { tool: "Bash", arg_match: "cat\\s+.*\\.env|printenv|env\\s*$" }
  then: { action: gate_deny, reason: "Blocked by safety gate (secrets exposure)" }
- id: deny-env-read-tool
  when: { tool: "Read", arg_match: "\\.env" }
  then: { action: gate_deny, reason: "Blocked by safety gate (secrets exposure)" }

- id: deny-git-destructive
  when: { tool: "Bash", arg_match: "git\\s+(reset\\s+--hard|clean\\s+-fd|checkout\\s+--)" }
  then: { action: gate_deny, reason: "Blocked by safety gate (destructive git command)" }

- id: deny-force-push
  when: { tool: "Bash", arg_match: "(^|&&\\s*|\\|\\|\\s*|[;|&]\\s*)git\\s+(?:-C\\s+\\S+\\s+)?push\\b[^;&|]*(--force(?:-with-lease)?|\\s-f(?:\\s|$))" }
  then: { action: gate_deny, reason: "Blocked by safety gate (force push)" }

- id: dependency-review
  when: { tool: "Bash", arg_match: "(npm|pnpm|yarn)\\s+(install|add)" }
  then: { action: log_only, reason: "Dependency change detected; review runtime dependency impact." }
`;

export const DEFAULT_LIMITS = {
  clarifyDeicticTokens: 8,
  featureReportMaxChars: 500,
  patchLines: 20,
  sameFailureLimit: 3,
  continuationBudget: 1,
  openStateMaxChars: 2500,
  nudgeBudgetBytes: 500,
};
