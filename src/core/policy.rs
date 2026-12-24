use crate::config::schema::{HarrietLimitsConfig, HarrietMode};
use crate::core::facts::{cached_regex, match_glob};
use crate::core::ledger::LedgerRecord;
use crate::core::triage::{Band, TurnFacts};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleAction {
    InjectNudge,
    InjectContext,
    RequireClarify,
    GateDeny,
    GateRewrite,
    StopVeto,
    #[default]
    LogOnly,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct RuleWhen {
    pub event: Option<String>,
    pub tool: Option<String>,
    pub arg_match: Option<String>,
    pub path_glob: Option<String>,
    pub same_failure_gte: Option<usize>,
    pub edits_since_test_gte: Option<usize>,
    pub completion_claim: Option<bool>,
    pub verification_missing: Option<bool>,
    pub source_touched: Option<bool>,
    pub substantive: Option<bool>,
    pub tests_untouched: Option<bool>,
    pub specs_present: Option<bool>,
    pub specs_untouched: Option<bool>,
    pub changelog_untouched: Option<bool>,
    pub intent: Option<String>,
    pub prompt_tokens_lte: Option<usize>,
    pub prompt_has_deictic: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct RuleThen {
    pub action: RuleAction,
    pub reason: Option<String>,
    pub text: Option<String>,
    pub dedupe_scope: Option<String>,
    pub rewrite_pattern: Option<String>,
    pub rewrite_replace: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub allow_bypass_permissions: Option<bool>,
    #[serde(default)]
    pub when: RuleWhen,
    pub then: RuleThen,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MatchedAction {
    pub rule_id: String,
    pub action: RuleAction,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rewritten_args: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PolicyDecision {
    pub band: Band,
    pub actions: Vec<MatchedAction>,
    pub observed_only: bool,
}

fn rule_matches(rule: &Rule, facts: &TurnFacts) -> bool {
    let w = &rule.when;
    if let Some(ev) = &w.event {
        if !facts.event.eq_ignore_ascii_case(ev) {
            return false;
        }
    }
    if let Some(tool) = &w.tool {
        let Some(ft) = &facts.tool else {
            return false;
        };
        if !ft.eq_ignore_ascii_case(tool) {
            return false;
        }
    }
    if let Some(pat) = &w.arg_match {
        let hay = facts.args.as_deref().unwrap_or("");
        match cached_regex(pat) {
            Some(re) if re.is_match(hay) => {}
            _ => return false,
        }
    }
    if let Some(glob) = &w.path_glob {
        let hay = facts.args.as_deref().unwrap_or("");
        if !match_glob(glob, hay) {
            return false;
        }
    }
    if let Some(n) = w.same_failure_gte {
        if facts.same_failure_count < n {
            return false;
        }
    }
    if let Some(n) = w.edits_since_test_gte {
        if facts.edits_since_test < n {
            return false;
        }
    }
    if let Some(b) = w.completion_claim {
        if facts.completion_claim != b {
            return false;
        }
    }
    if let Some(b) = w.verification_missing {
        if facts.verification_missing != b {
            return false;
        }
    }
    if let Some(b) = w.source_touched {
        if facts.source_touched != b {
            return false;
        }
    }
    if let Some(b) = w.substantive {
        if facts.substantive != b {
            return false;
        }
    }
    if let Some(b) = w.tests_untouched {
        if facts.tests_untouched != b {
            return false;
        }
    }
    if let Some(b) = w.specs_present {
        if facts.specs_present != b {
            return false;
        }
    }
    if let Some(b) = w.specs_untouched {
        if facts.specs_untouched != b {
            return false;
        }
    }
    if let Some(b) = w.changelog_untouched {
        if facts.changelog_untouched != b {
            return false;
        }
    }
    if let Some(intent_pat) = &w.intent {
        if !intent_pat
            .split('|')
            .any(|p| p.trim().eq_ignore_ascii_case(&facts.intent))
        {
            return false;
        }
    }
    if let Some(max_tok) = w.prompt_tokens_lte {
        if facts.prompt_tokens > max_tok {
            return false;
        }
    }
    if let Some(b) = w.prompt_has_deictic {
        if facts.has_deictic != b {
            return false;
        }
    }
    true
}

/// Per-fact dedup key for nudge/context actions: rule_id + band are implicit
/// (filtered on the ledger row); this covers the *fact signature* that made the
/// rule fire (bucketed `edits_since_test`, failure streak, triage flags).
/// A new nudge is allowed whenever the signature changes (e.g. new edits push
/// `edits_since_test` into the next bucket), while repeats within the same
/// bucket stay deduplicated.
pub fn nudge_facts_signature(facts: &TurnFacts) -> String {
    format!(
        "ets={};sfc={};vcm={};ct={};st={};tu={};su={};cu={}",
        facts.edits_since_test,
        facts.same_failure_count,
        facts.verification_missing,
        facts.completion_claim,
        facts.source_touched,
        facts.tests_untouched,
        facts.specs_untouched,
        facts.changelog_untouched
    )
}

fn already_nudged_for_facts(rule: &Rule, facts: &TurnFacts, ledger: &[LedgerRecord]) -> bool {
    match rule.then.dedupe_scope.as_deref() {
        Some("none") => false,
        // Legacy session-wide dedup (opt-in via `dedupe_scope: session`).
        Some("session") => ledger.iter().any(|r| {
            r.session == facts.session
                && r.rule_id.as_deref() == Some(rule.id.as_str())
                && r.band == "nudge"
        }),
        // Default: per-fact dedup keyed by signature. Records without a
        // signature (pre-fix ledgers) never suppress a new nudge.
        _ => {
            let sig = nudge_facts_signature(facts);
            ledger.iter().any(|r| {
                r.session == facts.session
                    && r.rule_id.as_deref() == Some(rule.id.as_str())
                    && r.band == "nudge"
                    && r.signature.as_deref() == Some(sig.as_str())
            })
        }
    }
}

pub fn evaluate_rules(
    rules: &[Rule],
    facts: &TurnFacts,
    ledger: &[LedgerRecord],
    mode: HarrietMode,
    bypass_permissions: bool,
    limits: &HarrietLimitsConfig,
) -> PolicyDecision {
    let mut actions = Vec::new();
    let mut band = Band::Pass;
    let mut nudge_bytes_used = 0usize;

    let prior_stop_vetos = ledger
        .iter()
        .filter(|r| r.session == facts.session && r.action == "stop_veto")
        .count();

    for rule in rules.iter().filter(|r| r.enabled) {
        if !rule_matches(rule, facts) {
            continue;
        }
        // Invariant: `loop-break` sets `allow_bypass_permissions: false` and MUST NOT be suppressed.
        if bypass_permissions && rule.allow_bypass_permissions != Some(false) {
            continue;
        }
        if rule.then.action == RuleAction::StopVeto && prior_stop_vetos >= limits.max_continuations
        {
            continue;
        }
        if matches!(
            rule.then.action,
            RuleAction::InjectNudge | RuleAction::InjectContext
        ) && already_nudged_for_facts(rule, facts, ledger)
        {
            continue;
        }

        let mut msg = rule
            .then
            .reason
            .clone()
            .or_else(|| rule.then.text.clone())
            .unwrap_or_else(|| format!("Rule `{}` triggered", rule.id));

        if matches!(
            rule.then.action,
            RuleAction::InjectNudge | RuleAction::InjectContext
        ) {
            let budget = limits.nudge_budget_bytes;
            if budget == 0 || nudge_bytes_used >= budget {
                continue;
            }
            let remaining = budget - nudge_bytes_used;
            if msg.len() > remaining {
                if nudge_bytes_used > 0 {
                    continue;
                }
                // Truncate on a UTF-8 char boundary: walk back from `remaining`
                // until we hit a valid boundary, then slice bytewise.
                let mut boundary = remaining.min(msg.len());
                while boundary > 0 && !msg.is_char_boundary(boundary) {
                    boundary -= 1;
                }
                msg = msg[..boundary].to_string();
            }
            nudge_bytes_used += msg.len();
        }

        match rule.then.action {
            RuleAction::GateDeny | RuleAction::StopVeto | RuleAction::RequireClarify => {
                band = Band::Block;
            }
            RuleAction::InjectNudge | RuleAction::InjectContext | RuleAction::GateRewrite => {
                if band != Band::Block {
                    band = Band::Nudge;
                }
            }
            RuleAction::LogOnly => {}
        }

        let rewritten_args = if rule.then.action == RuleAction::GateRewrite {
            if let (Some(pat), Some(rep), Some(orig)) = (
                &rule.then.rewrite_pattern,
                &rule.then.rewrite_replace,
                &facts.args,
            ) {
                cached_regex(pat).map(|re| re.replace_all(orig, rep.as_str()).to_string())
            } else {
                None
            }
        } else {
            None
        };

        actions.push(MatchedAction {
            rule_id: rule.id.clone(),
            action: rule.then.action,
            message: msg,
            rewritten_args,
        });
    }

    let observed_only = mode == HarrietMode::Observe;
    if observed_only {
        band = Band::Pass;
    }

    PolicyDecision {
        band,
        actions,
        observed_only,
    }
}

pub fn explain_rule(rule: &Rule, facts: &TurnFacts) -> Vec<String> {
    let w = &rule.when;
    let mut lines = Vec::new();
    let mark = |ok: bool| if ok { "✓" } else { "✗" };

    if let Some(ev) = &w.event {
        let ok = facts.event.eq_ignore_ascii_case(ev);
        lines.push(format!(
            "{} event={} (actual={})",
            mark(ok),
            ev,
            facts.event
        ));
    }
    if let Some(tool) = &w.tool {
        let actual = facts.tool.as_deref().unwrap_or("<none>");
        let ok = facts
            .tool
            .as_deref()
            .is_some_and(|t| t.eq_ignore_ascii_case(tool));
        lines.push(format!("{} tool={} (actual={})", mark(ok), tool, actual));
    }
    if let Some(pat) = &w.arg_match {
        let hay = facts.args.as_deref().unwrap_or("");
        let ok = cached_regex(pat).is_some_and(|re| re.is_match(hay));
        lines.push(format!("{} arg_match=/{}/ (args={:?})", mark(ok), pat, hay));
    }
    if let Some(glob) = &w.path_glob {
        let hay = facts.args.as_deref().unwrap_or("");
        let ok = match_glob(glob, hay);
        lines.push(format!("{} path_glob={} (args={:?})", mark(ok), glob, hay));
    }
    if let Some(n) = w.same_failure_gte {
        let ok = facts.same_failure_count >= n;
        lines.push(format!(
            "{} same_failure_gte={} (actual={})",
            mark(ok),
            n,
            facts.same_failure_count
        ));
    }
    if let Some(n) = w.edits_since_test_gte {
        let ok = facts.edits_since_test >= n;
        lines.push(format!(
            "{} edits_since_test_gte={} (actual={})",
            mark(ok),
            n,
            facts.edits_since_test
        ));
    }
    if let Some(b) = w.completion_claim {
        let ok = facts.completion_claim == b;
        lines.push(format!(
            "{} completion_claim={} (actual={})",
            mark(ok),
            b,
            facts.completion_claim
        ));
    }
    if let Some(b) = w.verification_missing {
        let ok = facts.verification_missing == b;
        lines.push(format!(
            "{} verification_missing={} (actual={})",
            mark(ok),
            b,
            facts.verification_missing
        ));
    }
    if let Some(b) = w.source_touched {
        let ok = facts.source_touched == b;
        lines.push(format!(
            "{} source_touched={} (actual={})",
            mark(ok),
            b,
            facts.source_touched
        ));
    }
    if let Some(b) = w.substantive {
        let ok = facts.substantive == b;
        lines.push(format!(
            "{} substantive={} (actual={})",
            mark(ok),
            b,
            facts.substantive
        ));
    }
    if let Some(intent) = &w.intent {
        let ok = intent
            .split('|')
            .any(|p| p.trim().eq_ignore_ascii_case(&facts.intent));
        lines.push(format!(
            "{} intent={} (actual={})",
            mark(ok),
            intent,
            facts.intent
        ));
    }
    if lines.is_empty() {
        lines.push("✓ (unconditional rule)".into());
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::presets::preset_rules;

    #[test]
    fn blocks_destructive_shell_and_never_suppresses_loop_break() {
        let mut rules = preset_rules("safety").unwrap();
        rules.extend(preset_rules("verification").unwrap());

        let rm_facts = TurnFacts {
            event: "PreToolUse".into(),
            tool: Some("Bash".into()),
            args: Some("rm -rf /tmp/everything".into()),
            ..Default::default()
        };
        let limits = HarrietLimitsConfig::default();
        let d1 = evaluate_rules(&rules, &rm_facts, &[], HarrietMode::Enforce, false, &limits);
        assert_eq!(d1.band, Band::Block);

        // With bypass_permissions=true, safety rule is bypassed, but loop-break is NEVER bypassed
        let loop_facts = TurnFacts {
            event: "PreToolUse".into(),
            tool: Some("Bash".into()),
            args: Some("cargo test".into()),
            same_failure_count: 3,
            ..Default::default()
        };
        let d2 = evaluate_rules(
            &rules,
            &loop_facts,
            &[],
            HarrietMode::Enforce,
            true,
            &limits,
        );
        assert_eq!(d2.band, Band::Block);
        assert!(d2.actions.iter().any(|a| a.rule_id == "loop-break"));
    }

    #[test]
    fn observe_mode_downgrades_band_to_pass() {
        let rules = preset_rules("safety").unwrap();
        let facts = TurnFacts {
            event: "PreToolUse".into(),
            tool: Some("Bash".into()),
            args: Some("git push --force origin main".into()),
            ..Default::default()
        };
        let limits = HarrietLimitsConfig::default();
        let dec = evaluate_rules(&rules, &facts, &[], HarrietMode::Observe, false, &limits);
        assert_eq!(dec.band, Band::Pass);
        assert!(dec.observed_only);
        assert!(!dec.actions.is_empty());
    }

    #[test]
    fn enforces_max_continuations_and_nudge_budget_bytes() {
        let rules = preset_rules("verification").unwrap();
        let stop_facts = TurnFacts {
            event: "Stop".into(),
            session: "s-budget".into(),
            completion_claim: true,
            verification_missing: true,
            ..Default::default()
        };
        let limits = HarrietLimitsConfig {
            max_continuations: 1,
            nudge_budget_bytes: 20,
            ..Default::default()
        };
        let d1 = evaluate_rules(
            &rules,
            &stop_facts,
            &[],
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert_eq!(d1.band, Band::Block);

        let prior = vec![LedgerRecord {
            ts: "1".into(),
            host: "codex".into(),
            session: "s-budget".into(),
            event: "Stop".into(),
            rule_id: Some("completion-verification".into()),
            band: "block".into(),
            action: "stop_veto".into(),
            bytes_injected: 0,
            outcome: Some("block".into()),
            signature: None,
            tool: None,
        }];
        let d2 = evaluate_rules(
            &rules,
            &stop_facts,
            &prior,
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert_eq!(d2.band, Band::Pass);

        let nudge_facts = TurnFacts {
            event: "PreToolUse".into(),
            session: "s-budget".into(),
            edits_since_test: 1,
            ..Default::default()
        };
        let dn = evaluate_rules(
            &rules,
            &nudge_facts,
            &[],
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert_eq!(dn.band, Band::Nudge);
        assert!(dn.actions[0].message.len() <= 20);
    }

    #[test]
    fn nudge_dedup_is_per_facts_not_once_per_session() {
        let rules = preset_rules("verification").unwrap();
        let limits = HarrietLimitsConfig::default();

        let make_facts = |ets: usize| TurnFacts {
            event: "PreToolUse".into(),
            session: "s-dedup".into(),
            edits_since_test: ets,
            ..Default::default()
        };

        // First nudge at edits_since_test=1 fires.
        let f1 = make_facts(1);
        let d1 = evaluate_rules(&rules, &f1, &[], HarrietMode::Enforce, false, &limits);
        assert_eq!(d1.band, Band::Nudge);

        // Same fact bucket (ets=1) stays deduplicated.
        let prior_same = vec![LedgerRecord {
            ts: "1".into(),
            host: "codex".into(),
            session: "s-dedup".into(),
            event: "PreToolUse".into(),
            rule_id: Some("test-after-edits".into()),
            band: "nudge".into(),
            action: "inject_nudge".into(),
            bytes_injected: 10,
            outcome: Some("nudge".into()),
            signature: Some(nudge_facts_signature(&f1)),
            tool: None,
        }];
        let d2 = evaluate_rules(
            &rules,
            &f1,
            &prior_same,
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert_eq!(d2.band, Band::Pass);

        // New edits (ets=2) change the fact signature -> nudge re-fires.
        let f2 = make_facts(2);
        let d3 = evaluate_rules(
            &rules,
            &f2,
            &prior_same,
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert_eq!(d3.band, Band::Nudge);
        assert!(d3.actions.iter().any(|a| a.rule_id == "test-after-edits"));

        // Legacy records without a signature never suppress a nudge.
        let mut legacy = prior_same.clone();
        legacy[0].signature = None;
        let d4 = evaluate_rules(&rules, &f1, &legacy, HarrietMode::Enforce, false, &limits);
        assert_eq!(d4.band, Band::Nudge);

        // dedupe_scope: session still dedupes across fact changes.
        let mut session_rules = preset_rules("verification").unwrap();
        session_rules[1].then.dedupe_scope = Some("session".into());
        let d5 = evaluate_rules(
            &session_rules,
            &f2,
            &prior_same,
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert!(!d5.actions.iter().any(|a| a.rule_id == "test-after-edits"));
    }

    #[test]
    fn nudge_budget_truncates_on_utf8_boundary() {
        let rules = vec![Rule {
            id: "utf8-budget".into(),
            enabled: true,
            allow_bypass_permissions: None,
            when: RuleWhen {
                event: Some("PreToolUse".into()),
                ..Default::default()
            },
            then: RuleThen {
                action: RuleAction::InjectNudge,
                text: Some("café — ñ".into()),
                ..Default::default()
            },
        }];

        // "café — ñ" bytes: c(0) a(1) f(2) é(3..5) ' '(5) —(6..9) ' '(9) ñ(10..12) = 12 bytes.
        // Budget 4 falls mid-'é' (bytes 3..5): not a char boundary.
        let msg = "café — ñ".to_string();
        let budget = 4usize;

        // Exercise the real truncation path via evaluate_rules.
        let facts = TurnFacts {
            event: "PreToolUse".into(),
            session: "s-utf8".into(),
            ..Default::default()
        };
        let limits = HarrietLimitsConfig {
            max_continuations: 1,
            nudge_budget_bytes: budget,
            ..Default::default()
        };
        let dec = evaluate_rules(&rules, &facts, &[], HarrietMode::Enforce, false, &limits);
        let out = &dec.actions[0].message;

        // Truncated message must be valid UTF-8 and within budget.
        assert!(std::str::from_utf8(out.as_bytes()).is_ok());
        assert!(out.len() <= budget, "len {} > budget {}", out.len(), budget);
        // Sanity: full message is longer than budget and non-ASCII.
        assert!(msg.len() > budget);
        assert_ne!(out, "café — ñ");
        // Byte 4 is mid-'é'; walking back lands on boundary 3 -> "caf".
        assert_eq!(out, "caf");
    }

    #[test]
    fn repeated_evaluations_reuse_compiled_patterns() {
        use crate::core::facts::{clear_regex_cache, regex_cache_contains, regex_cache_len};
        use crate::core::test_commands::{is_test_command, DEFAULT_TEST_COMMAND_PATTERNS};

        clear_regex_cache();
        let arg_pat = r"cargo\s+test";
        let rewrite_pat = r"\bcargo\b";
        let rules = vec![Rule {
            id: "cached-regex".into(),
            enabled: true,
            allow_bypass_permissions: None,
            when: RuleWhen {
                event: Some("PreToolUse".into()),
                arg_match: Some(arg_pat.into()),
                path_glob: Some("**".into()),
                ..Default::default()
            },
            then: RuleThen {
                action: RuleAction::GateRewrite,
                rewrite_pattern: Some(rewrite_pat.into()),
                rewrite_replace: Some("echo".into()),
                ..Default::default()
            },
        }];
        let facts = TurnFacts {
            event: "PreToolUse".into(),
            session: "s-cache".into(),
            args: Some("cargo test".into()),
            ..Default::default()
        };
        let limits = HarrietLimitsConfig::default();
        let pats: Vec<String> = DEFAULT_TEST_COMMAND_PATTERNS
            .iter()
            .map(|s| (*s).to_string())
            .collect();

        let d1 = evaluate_rules(&rules, &facts, &[], HarrietMode::Enforce, false, &limits);
        assert_eq!(d1.actions.len(), 1);
        assert_eq!(d1.actions[0].rewritten_args.as_deref(), Some("echo test"));

        // Warm all four call sites, then assert no further compilation occurs.
        assert!(explain_rule(&rules[0], &facts)
            .iter()
            .all(|line| line.starts_with('✓')));
        assert!(is_test_command("cargo test", &pats));
        assert!(match_glob("src/**", "src/main.rs"));
        let len1 = regex_cache_len();

        for _ in 0..5 {
            let d = evaluate_rules(&rules, &facts, &[], HarrietMode::Enforce, false, &limits);
            assert_eq!(d, d1);
            assert!(explain_rule(&rules[0], &facts)
                .iter()
                .all(|line| line.starts_with('✓')));
            assert!(is_test_command("cargo test", &pats));
            assert!(match_glob("src/**", "src/main.rs"));
            assert_eq!(regex_cache_len(), len1, "patterns were recompiled");
        }
        assert!(regex_cache_contains(arg_pat));
        assert!(regex_cache_contains(rewrite_pat));

        // Invalid patterns never match or rewrite and never enter the cache.
        let bad_rules = vec![Rule {
            id: "bad-regex".into(),
            when: RuleWhen {
                event: Some("PreToolUse".into()),
                arg_match: Some("[".into()),
                ..Default::default()
            },
            then: RuleThen {
                action: RuleAction::GateRewrite,
                rewrite_pattern: Some("[".into()),
                rewrite_replace: Some("echo".into()),
                ..Default::default()
            },
            ..rules[0].clone()
        }];
        let d_bad = evaluate_rules(
            &bad_rules,
            &facts,
            &[],
            HarrietMode::Enforce,
            false,
            &limits,
        );
        assert!(d_bad.actions.is_empty());
        assert!(!regex_cache_contains("["));
        assert_eq!(regex_cache_len(), len1);
    }
}
