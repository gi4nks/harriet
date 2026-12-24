use crate::core::policy::{Rule, RuleAction, RuleThen, RuleWhen};

pub const DEFAULT_PRESETS: &[&str] = &["safety", "verification"];
pub const ALL_PRESETS: &[&str] = &[
    "safety",
    "verification",
    "spec-driven",
    "clarify",
    "artifacts",
];

fn rule(id: &str, when: RuleWhen, then: RuleThen, allow_bypass: Option<bool>) -> Rule {
    Rule {
        id: id.to_string(),
        enabled: true,
        allow_bypass_permissions: allow_bypass,
        when,
        then,
    }
}

pub fn preset_rules(name: &str) -> Result<Vec<Rule>, String> {
    match name {
        "safety" => Ok(vec![
            // Safety gates are unbypassable: permission_mode=bypassPermissions must not disable them.
            rule(
                "deny-destructive-shell",
                RuleWhen {
                    tool: Some("Bash".into()),
                    arg_match: Some(r"(?:^|[\s;&|])rm\s+(?:-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)|--recursive\s+--force|--force\s+--recursive|-r\s+-f|-f\s+-r)|docker(?:\s+|-)compose\s+down\s+-v".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("Blocked by safety gate (destructive command)".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "deny-env-read",
                RuleWhen {
                    tool: Some("Bash".into()),
                    arg_match: Some(r"(?:^|[\s;&|])(?:cat|head|tail|less|more|grep|awk|sed|bat|source|\.)\s+[^\n;|&]*\.env(?:\b|\.)|(?:^|[;&|]\s*)printenv\b|(?:^|[;&|]\s*)env\s*$".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("Blocked by safety gate (secrets exposure)".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "deny-env-read-tool",
                RuleWhen {
                    tool: Some("Read".into()),
                    arg_match: Some(r"(?:^|[/\\])\.env(?:\.|$)".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("Blocked by safety gate (secrets exposure)".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "deny-git-destructive",
                RuleWhen {
                    tool: Some("Bash".into()),
                    arg_match: Some(r"git\s+(?:reset\s+--hard|clean\s+(?:-[a-zA-Z]*f[a-zA-Z]*d|-[a-zA-Z]*d[a-zA-Z]*f|-f\s+-d|-d\s+-f)|checkout\s+--)".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("Blocked by safety gate (destructive git command)".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "deny-force-push",
                RuleWhen {
                    tool: Some("Bash".into()),
                    arg_match: Some(r"(^|&&\s*|\|\|\s*|[;|&]\s*)git\s+(?:-C\s+\S+\s+)?push\b[^;&|]*(--force(?:-with-lease)?|\s-f(?:\s|$))".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("Blocked by safety gate (force push)".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "dependency-review",
                RuleWhen {
                    tool: Some("Bash".into()),
                    arg_match: Some(r"(npm|pnpm|yarn|bun)\s+(install|add)".into()),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::LogOnly,
                    reason: Some("Dependency change detected; review runtime dependency impact.".into()),
                    ..Default::default()
                },
                Some(false),
            ),
        ]),
        "verification" => Ok(vec![
            rule(
                "loop-break",
                RuleWhen {
                    tool: Some("Bash".into()),
                    same_failure_gte: Some(3),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::GateDeny,
                    reason: Some("3x identical failure. Switch strategy: read the failing assertion, reproduce minimally, or escalate to the user. Re-running is denied (budget).".into()),
                    ..Default::default()
                },
                Some(false),
            ),
            rule(
                "test-after-edits",
                RuleWhen {
                    edits_since_test_gte: Some(1),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::InjectNudge,
                    text: Some("Source edits are pending verification. Run the relevant tests before continuing.".into()),
                    // Per-fact dedup: re-fires when the fact bucket changes (new edits).
                    dedupe_scope: Some("facts".into()),
                    ..Default::default()
                },
                None,
            ),
            rule(
                "completion-verification",
                RuleWhen {
                    completion_claim: Some(true),
                    verification_missing: Some(true),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::StopVeto,
                    reason: Some("Before claiming completion, run the relevant tests and report their result.".into()),
                    ..Default::default()
                },
                None,
            ),
            rule(
                "tests-sync",
                RuleWhen {
                    source_touched: Some(true),
                    substantive: Some(true),
                    tests_untouched: Some(true),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::InjectNudge,
                    text: Some("This source change has no matching test change. Add or update a focused regression test before continuing.".into()),
                    // Per-fact dedup: re-fires when the fact bucket changes (e.g. new edits).
                    dedupe_scope: Some("facts".into()),
                    ..Default::default()
                },
                None,
            ),
        ]),
        "spec-driven" => Ok(vec![
            rule(
                "spec-preflight",
                RuleWhen {
                    event: Some("prompt".into()),
                    intent: Some("fix|implement|add".into()),
                    specs_present: Some(true),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::InjectNudge,
                    dedupe_scope: Some("none".into()),
                    text: Some("Before editing source, inspect the specification index and relevant contract. Update or add a spec if behavior changes; note 'Spec impact: none' for internal refactors.".into()),
                    ..Default::default()
                },
                None,
            ),
            rule(
                "spec-sync",
                RuleWhen {
                    source_touched: Some(true),
                    substantive: Some(true),
                    specs_present: Some(true),
                    specs_untouched: Some(true),
                    ..Default::default()
                },
                RuleThen {
                    action: RuleAction::InjectNudge,
                    text: Some("Source files changed with no spec update. Update the relevant spec or note 'Spec impact: none'.".into()),
                    ..Default::default()
                },
                None,
            ),
        ]),
        "clarify" => Ok(vec![rule(
            "clarify-short-deictic",
            RuleWhen {
                event: Some("prompt".into()),
                prompt_tokens_lte: Some(8),
                prompt_has_deictic: Some(true),
                ..Default::default()
            },
            RuleThen {
                action: RuleAction::InjectNudge,
                dedupe_scope: Some("none".into()),
                text: Some("Prompt is brief/deictic. Confirm exact target file, symbol, or expected outcome before editing.".into()),
                ..Default::default()
            },
            None,
        )]),
        "artifacts" => Ok(vec![rule(
            "changelog-sync",
            RuleWhen {
                source_touched: Some(true),
                substantive: Some(true),
                changelog_untouched: Some(true),
                ..Default::default()
            },
            RuleThen {
                action: RuleAction::InjectNudge,
                text: Some("Substantive source changes without a CHANGELOG update. Record user-facing changes under [Unreleased].".into()),
                ..Default::default()
            },
            None,
        )]),
        other => Err(format!("Unknown preset `{}` (valid: {})", other, ALL_PRESETS.join(", "))),
    }
}

pub fn resolve_preset_rules(presets: &[String]) -> Result<Vec<Rule>, String> {
    let mut out = Vec::new();
    for p in presets {
        out.extend(preset_rules(p.trim())?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_all_presets_and_preserves_loop_break_invariant() {
        let all: Vec<String> = ALL_PRESETS.iter().map(|s| s.to_string()).collect();
        let rules = resolve_preset_rules(&all).unwrap();
        let lb = rules.iter().find(|r| r.id == "loop-break").unwrap();
        assert_eq!(lb.allow_bypass_permissions, Some(false));
        assert!(preset_rules("nonexistent").is_err());
    }

    #[test]
    fn every_safety_preset_rule_is_unbypassable() {
        let rules = preset_rules("safety").unwrap();
        let ids = [
            "deny-destructive-shell",
            "deny-env-read",
            "deny-env-read-tool",
            "deny-git-destructive",
            "deny-force-push",
            "dependency-review",
        ];
        assert_eq!(rules.len(), ids.len());
        for id in ids {
            let r = rules.iter().find(|r| r.id == id).unwrap();
            assert_eq!(r.allow_bypass_permissions, Some(false), "rule `{id}`");
        }
    }
}
