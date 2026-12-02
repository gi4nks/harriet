use crate::core::policy::Rule;
use regex::Regex;
use std::collections::HashSet;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LintIssue {
    pub severity: &'static str,
    pub rule_id: String,
    pub message: String,
}

pub fn lint_rules(rules: &[Rule]) -> Vec<LintIssue> {
    let mut issues = Vec::new();
    let mut seen = HashSet::new();
    for r in rules {
        if !seen.insert(r.id.clone()) {
            issues.push(LintIssue {
                severity: "error",
                rule_id: r.id.clone(),
                message: "Duplicate rule id".into(),
            });
        }
        if let Some(pat) = &r.when.arg_match {
            if let Err(e) = Regex::new(pat) {
                issues.push(LintIssue {
                    severity: "error",
                    rule_id: r.id.clone(),
                    message: format!("Invalid regex in arg_match: {}", e),
                });
            }
        }
        if let Some(pat) = &r.then.rewrite_pattern {
            if let Err(e) = Regex::new(pat) {
                issues.push(LintIssue {
                    severity: "error",
                    rule_id: r.id.clone(),
                    message: format!("Invalid regex in rewrite_pattern: {}", e),
                });
            }
        }
        if r.id == "loop-break" && r.allow_bypass_permissions != Some(false) {
            issues.push(LintIssue {
                severity: "error",
                rule_id: r.id.clone(),
                message: "loop-break must set allow_bypass_permissions: false".into(),
            });
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::policy::{RuleAction, RuleThen, RuleWhen};

    #[test]
    fn detects_invalid_regex_and_duplicate_ids() {
        let r1 = Rule {
            id: "bad-re".into(),
            enabled: true,
            allow_bypass_permissions: None,
            when: RuleWhen {
                arg_match: Some("[unclosed".into()),
                ..Default::default()
            },
            then: RuleThen {
                action: RuleAction::GateDeny,
                ..Default::default()
            },
        };
        let r2 = r1.clone();
        let issues = lint_rules(&[r1, r2]);
        assert!(issues.len() >= 2);
    }
}
