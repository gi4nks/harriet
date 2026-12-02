use crate::config::schema::LoadedConfig;
use crate::core::policy::evaluate_rules;
use crate::core::triage::{triage_prompt, Band, TurnFacts};
use serde::Deserialize;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize)]
pub struct RuleTestCase {
    pub name: String,
    #[serde(default = "default_event")]
    pub event: String,
    pub tool: Option<String>,
    pub args: Option<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub same_failure_count: usize,
    #[serde(default)]
    pub edits_since_test: usize,
    #[serde(default)]
    pub bypass_permissions: bool,
    pub expect_band: String,
    pub expect_rule: Option<String>,
    pub expect_rewrite: Option<String>,
}

fn default_event() -> String {
    "PreToolUse".to_string()
}

#[derive(Debug, Clone, Deserialize)]
pub struct RuleTestSuite {
    pub cases: Vec<RuleTestCase>,
}

#[derive(Debug, Clone)]
pub struct CaseOutcome {
    pub name: String,
    pub passed: bool,
    pub detail: String,
}

pub fn load_test_suite(path: &Path) -> Result<RuleTestSuite, String> {
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed reading {}: {}", path.display(), e))?;
    let is_json = path.extension().and_then(|e| e.to_str()) == Some("json");
    if is_json {
        serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON test suite: {}", e))
    } else {
        serde_yaml::from_str(&raw).map_err(|e| format!("Invalid YAML test suite: {}", e))
    }
}

pub fn run_test_suite(loaded: &LoadedConfig, suite: &RuleTestSuite) -> Vec<CaseOutcome> {
    let mut results = Vec::new();
    for case in &suite.cases {
        let (tokens, deictic, intent, done) =
            triage_prompt(&case.prompt, &loaded.config.detection.locales);
        let facts = TurnFacts {
            event: case.event.clone(),
            host: "test".into(),
            session: "rule-test".into(),
            tool: case.tool.clone(),
            args: case.args.clone(),
            prompt: case.prompt.clone(),
            prompt_tokens: tokens,
            has_deictic: deictic,
            intent,
            completion_claim: done,
            same_failure_count: case.same_failure_count,
            edits_since_test: case.edits_since_test,
            ..Default::default()
        };
        let dec = evaluate_rules(
            &loaded.effective_rules,
            &facts,
            &[],
            loaded.config.mode,
            case.bypass_permissions,
            &loaded.config.limits,
        );
        let actual_band = match dec.band {
            Band::Block => "block",
            Band::Nudge => "nudge",
            Band::Pass => "pass",
        };
        let mut ok = actual_band.eq_ignore_ascii_case(&case.expect_band);
        let mut reasons = Vec::new();
        if !ok {
            reasons.push(format!(
                "expected band `{}`, got `{}`",
                case.expect_band, actual_band
            ));
        }
        if let Some(exp_rule) = &case.expect_rule {
            if !dec.actions.iter().any(|a| &a.rule_id == exp_rule) {
                ok = false;
                reasons.push(format!("expected rule `{}` to match", exp_rule));
            }
        }
        if let Some(exp_rw) = &case.expect_rewrite {
            let actual_rw = dec
                .actions
                .iter()
                .find_map(|a| a.rewritten_args.as_deref())
                .unwrap_or("<none>");
            if actual_rw != exp_rw {
                ok = false;
                reasons.push(format!(
                    "expected rewrite `{}`, got `{}`",
                    exp_rw, actual_rw
                ));
            }
        }
        results.push(CaseOutcome {
            name: case.name.clone(),
            passed: ok,
            detail: if ok {
                format!("band={}", actual_band)
            } else {
                reasons.join("; ")
            },
        });
    }
    results
}
