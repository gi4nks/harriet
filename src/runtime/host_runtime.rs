use crate::config::paths::{resolve_cache_dir, resolve_state_dir};
use crate::config::schema::{diagnose, load_effective_config, HarrietMode, LogLevel};
use crate::core::facts::{collect_facts, invalidate_facts_cache};
use crate::core::ledger::{
    append_row, compile_open_state, default_schema_version, ledger_file_path, now_iso_utc,
    prune_ledger, read_recent_rows, LedgerRecord,
};
use crate::core::policy::{
    evaluate_rules, nudge_facts_signature, MatchedAction, PolicyDecision, RuleAction,
};
use crate::core::test_commands::is_test_command;
use crate::core::triage::Band;
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Debug, Clone)]
pub struct NormalizedEvent {
    pub host: String,
    pub event: String,
    pub session: String,
    pub tool: Option<String>,
    pub args: Option<String>,
    pub prompt: String,
    pub bypass_permissions: bool,
    pub exit_code: Option<i32>,
    pub stderr: Option<String>,
}

fn failure_signature(cmd: Option<&str>, stderr: Option<&str>) -> Option<String> {
    let mut h = Sha256::new();
    h.update(cmd.unwrap_or("").as_bytes());
    h.update(b"\0");
    h.update(stderr.unwrap_or("").as_bytes());
    let d = h.finalize();
    Some(format!("{:02x}{:02x}{:02x}{:02x}", d[0], d[1], d[2], d[3]))
}

/// Surface ledger write failures on stderr without failing closed or touching stdout.
fn log_append_result(path: &Path, result: Result<(), String>) {
    if let Err(e) = result {
        diagnose!(
            LogLevel::Error,
            "ledger append failed ({}): {} (continuing)",
            path.display(),
            e
        );
    }
}

pub fn process_event(
    cwd: &Path,
    home: &Path,
    ev: &NormalizedEvent,
) -> Result<PolicyDecision, String> {
    let loaded = load_effective_config(cwd, home)?;
    let state_dir = resolve_state_dir(loaded.config.storage.state_dir.as_deref(), home);
    let cache_dir = resolve_cache_dir(loaded.config.storage.cache_dir.as_deref(), home);
    let ledger_path = ledger_file_path(&state_dir);
    if loaded.config.limits.auto_prune_days > 0 {
        let _ = prune_ledger(&state_dir, loaded.config.limits.auto_prune_days);
    }
    let rows = read_recent_rows(&state_dir, loaded.config.limits.ledger_scan_max_rows);

    // Restore open session state on SessionStart / PostCompact
    let ev_lower = ev.event.to_ascii_lowercase();
    if matches!(
        ev_lower.as_str(),
        "sessionstart" | "session_start" | "postcompact" | "post_compact"
    ) {
        if loaded.config.mode == HarrietMode::Observe {
            return Ok(PolicyDecision {
                band: Band::Pass,
                actions: Vec::new(),
                observed_only: true,
            });
        }
        let budget = loaded.config.limits.nudge_budget_bytes;
        let compiled = if budget == 0 {
            String::new()
        } else {
            compile_open_state(
                &rows,
                &ev.session,
                loaded.config.limits.open_state_max_chars,
            )
        };
        let open_state = if compiled.len() > budget {
            // Truncate on a UTF-8 char boundary, matching policy nudge budgeting.
            let mut boundary = budget;
            while boundary > 0 && !compiled.is_char_boundary(boundary) {
                boundary -= 1;
            }
            compiled[..boundary].to_string()
        } else {
            compiled
        };
        if !open_state.is_empty() {
            let bytes = open_state.len();
            log_append_result(
                &ledger_path,
                append_row(
                    &ledger_path,
                    &LedgerRecord {
                        schema_version: default_schema_version(),
                        ts: now_iso_utc(),
                        host: ev.host.clone(),
                        session: ev.session.clone(),
                        event: ev.event.clone(),
                        rule_id: Some("open-state-restore".into()),
                        band: "pass".into(),
                        action: "inject_context".into(),
                        bytes_injected: bytes,
                        outcome: Some("pass".into()),
                        signature: None,
                        tool: ev.tool.clone(),
                        observed_only: loaded.config.mode == HarrietMode::Observe,
                    },
                ),
            );
            return Ok(PolicyDecision {
                band: Band::Nudge,
                actions: vec![MatchedAction {
                    rule_id: "open-state-restore".into(),
                    action: RuleAction::InjectContext,
                    message: open_state,
                    rewritten_args: None,
                }],
                observed_only: false,
            });
        }
        return Ok(PolicyDecision {
            band: Band::Pass,
            actions: Vec::new(),
            observed_only: false,
        });
    }

    // Track PostToolUse outcomes and invalidate facts cache
    if matches!(
        ev_lower.as_str(),
        "posttooluse" | "post_tool" | "post_bash" | "post_edit"
    ) {
        invalidate_facts_cache(&cache_dir, cwd);
        let is_test = ev.tool.as_deref() == Some("Bash")
            && ev
                .args
                .as_deref()
                .is_some_and(|c| is_test_command(c, &loaded.config.detection.test_commands));
        let (outcome, sig) = match ev.exit_code {
            Some(0) if is_test => (Some("test_pass".to_string()), None),
            Some(0) => (Some("success".to_string()), None),
            Some(_) => (
                Some("failure".to_string()),
                failure_signature(ev.args.as_deref(), ev.stderr.as_deref()),
            ),
            None => (None, None),
        };
        log_append_result(
            &ledger_path,
            append_row(
                &ledger_path,
                &LedgerRecord {
                    schema_version: default_schema_version(),
                    ts: now_iso_utc(),
                    host: ev.host.clone(),
                    session: ev.session.clone(),
                    event: ev.event.clone(),
                    rule_id: None,
                    band: "pass".into(),
                    action: "post_tool".into(),
                    bytes_injected: 0,
                    outcome,
                    signature: sig,
                    tool: ev.tool.clone(),
                    observed_only: loaded.config.mode == HarrietMode::Observe,
                },
            ),
        );
        return Ok(PolicyDecision {
            band: Band::Pass,
            actions: Vec::new(),
            observed_only: false,
        });
    }

    let facts = collect_facts(
        cwd,
        &loaded.config,
        &ev.event,
        &ev.host,
        &ev.session,
        ev.tool.as_deref(),
        ev.args.as_deref(),
        &ev.prompt,
        &rows,
        Some(&cache_dir),
    );

    let decision = evaluate_rules(
        &loaded.effective_rules,
        &facts,
        &rows,
        loaded.config.mode,
        ev.bypass_permissions,
        &loaded.config.limits,
    );

    if decision.actions.is_empty() {
        log_append_result(
            &ledger_path,
            append_row(
                &ledger_path,
                &LedgerRecord {
                    schema_version: default_schema_version(),
                    ts: now_iso_utc(),
                    host: ev.host.clone(),
                    session: ev.session.clone(),
                    event: ev.event.clone(),
                    rule_id: None,
                    band: "pass".into(),
                    action: "pass".into(),
                    bytes_injected: 0,
                    outcome: None,
                    signature: None,
                    tool: ev.tool.clone(),
                    observed_only: decision.observed_only,
                },
            ),
        );
    } else {
        for act in &decision.actions {
            let band_str = match decision.band {
                Band::Block => "block",
                Band::Nudge => "nudge",
                Band::Pass => "pass",
            };
            let action_str = match act.action {
                RuleAction::GateDeny => "gate_deny",
                RuleAction::StopVeto => "stop_veto",
                RuleAction::RequireClarify => "require_clarify",
                RuleAction::InjectNudge => "inject_nudge",
                RuleAction::InjectContext => "inject_context",
                RuleAction::GateRewrite => "gate_rewrite",
                RuleAction::LogOnly => "log_only",
            };
            let bytes = if matches!(
                act.action,
                RuleAction::InjectNudge | RuleAction::InjectContext
            ) {
                act.message.len()
            } else {
                0
            };
            log_append_result(
                &ledger_path,
                append_row(
                    &ledger_path,
                    &LedgerRecord {
                        schema_version: default_schema_version(),
                        ts: now_iso_utc(),
                        host: ev.host.clone(),
                        session: ev.session.clone(),
                        event: ev.event.clone(),
                        rule_id: Some(act.rule_id.clone()),
                        band: band_str.into(),
                        action: action_str.into(),
                        bytes_injected: bytes,
                        outcome: Some(band_str.into()),
                        signature: if matches!(
                            act.action,
                            RuleAction::InjectNudge | RuleAction::InjectContext
                        ) {
                            Some(nudge_facts_signature(&facts))
                        } else {
                            None
                        },
                        tool: ev.tool.clone(),
                        observed_only: decision.observed_only,
                    },
                ),
            );
        }
    }

    Ok(decision)
}
