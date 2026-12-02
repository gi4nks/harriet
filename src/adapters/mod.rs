use crate::core::policy::{PolicyDecision, RuleAction};
use crate::core::triage::Band;
use crate::runtime::host_runtime::NormalizedEvent;
use serde_json::{json, Value};

pub const VALID_HOSTS: &[&str] = &["codex", "claude-code", "antigravity", "opencode", "pi"];

pub fn is_valid_host(host: &str) -> bool {
    VALID_HOSTS.contains(&host.to_ascii_lowercase().as_str())
}

pub fn parse_host_payload(host: &str, event: &str, raw_stdin: &str) -> NormalizedEvent {
    let v: Value = serde_json::from_str(raw_stdin.trim()).unwrap_or_else(|_| json!({}));

    let session = v
        .get("session_id")
        .or_else(|| v.get("sessionId"))
        .or_else(|| v.get("session"))
        .and_then(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("default")
        .to_string();

    let tool = v
        .get("tool_name")
        .or_else(|| v.get("tool"))
        .and_then(|s| s.as_str())
        .map(str::to_string);

    let input = v.get("tool_input").or_else(|| v.get("input"));
    let args = input
        .and_then(|inp| {
            inp.get("command")
                .or_else(|| inp.get("file_path"))
                .or_else(|| inp.get("path"))
                .or_else(|| inp.get("args"))
                .and_then(|s| s.as_str())
                .map(str::to_string)
        })
        .or_else(|| v.get("args").and_then(|s| s.as_str()).map(str::to_string));

    let prompt = v
        .get("prompt")
        .or_else(|| v.get("user_prompt"))
        .or_else(|| v.get("last_assistant_message"))
        .or_else(|| v.get("message"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();

    let bypass_permissions = v
        .get("permission_mode")
        .and_then(|s| s.as_str())
        .is_some_and(|m| m == "bypassPermissions");

    let exit_code = v
        .get("tool_response")
        .and_then(|r| r.get("exit_code").or_else(|| r.get("exitCode")))
        .or_else(|| v.get("exit_code"))
        .and_then(|n| n.as_i64())
        .map(|n| n as i32);

    let stderr = v
        .get("tool_response")
        .and_then(|r| r.get("stderr"))
        .or_else(|| v.get("stderr"))
        .and_then(|s| s.as_str())
        .map(str::to_string);

    NormalizedEvent {
        host: host.to_ascii_lowercase(),
        event: event.to_string(),
        session,
        tool,
        args,
        prompt,
        bypass_permissions,
        exit_code,
        stderr,
    }
}

pub fn serialize_host_decision(host: &str, event: &str, decision: &PolicyDecision) -> Value {
    if decision.observed_only || decision.band == Band::Pass {
        return json!({});
    }

    match host.to_ascii_lowercase().as_str() {
        "opencode" | "pi" => serialize_canonical(event, decision),
        _ => {
            if decision.band == Band::Block {
                let reason = decision
                    .actions
                    .iter()
                    .find(|a| {
                        matches!(
                            a.action,
                            RuleAction::GateDeny
                                | RuleAction::StopVeto
                                | RuleAction::RequireClarify
                        )
                    })
                    .map(|a| a.message.clone())
                    .unwrap_or_else(|| "Blocked by Harriet policy".into());
                if event.eq_ignore_ascii_case("Stop") {
                    return json!({
                        "decision": "block",
                        "reason": reason
                    });
                }
                return json!({
                    "hookSpecificOutput": {
                        "hookEventName": event,
                        "permissionDecision": "deny",
                        "permissionDecisionReason": reason
                    }
                });
            }

            if let Some(rewritten) = decision.actions.iter().find_map(|a| {
                if a.action == RuleAction::GateRewrite {
                    a.rewritten_args.as_ref().map(|r| (r, &a.message))
                } else {
                    None
                }
            }) {
                return json!({
                    "hookSpecificOutput": {
                        "hookEventName": event,
                        "permissionDecision": "allow",
                        "updatedInput": { "command": rewritten.0 },
                        "additionalContext": rewritten.1
                    }
                });
            }

            let nudges: Vec<String> = decision
                .actions
                .iter()
                .filter(|a| {
                    matches!(
                        a.action,
                        RuleAction::InjectNudge | RuleAction::InjectContext
                    )
                })
                .map(|a| a.message.clone())
                .collect();
            if nudges.is_empty() {
                json!({})
            } else {
                json!({
                    "hookSpecificOutput": {
                        "hookEventName": event,
                        "additionalContext": nudges.join("\n")
                    }
                })
            }
        }
    }
}

pub fn serialize_canonical(kind: &str, decision: &PolicyDecision) -> Value {
    let band_str = match decision.band {
        Band::Block => "block",
        Band::Nudge => "nudge",
        Band::Pass => "pass",
    };
    let dec_str = if decision.band == Band::Block {
        "block"
    } else {
        "pass"
    };
    let actions: Vec<Value> = decision
        .actions
        .iter()
        .map(|a| {
            let k = match a.action {
                RuleAction::GateDeny => "gate_deny",
                RuleAction::StopVeto => "stop_veto",
                RuleAction::RequireClarify => "require_clarify",
                RuleAction::InjectNudge => "inject_nudge",
                RuleAction::InjectContext => "inject_context",
                RuleAction::GateRewrite => "gate_rewrite",
                RuleAction::LogOnly => "log_only",
            };
            let mut obj = json!({
                "ruleId": a.rule_id,
                "kind": k,
                "reason": a.message,
                "text": a.message
            });
            if let Some(rw) = &a.rewritten_args {
                obj["rewrittenArgs"] = json!(rw);
            }
            obj
        })
        .collect();
    json!({
        "kind": kind,
        "band": band_str,
        "decision": dec_str,
        "actions": actions
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::policy::MatchedAction;

    #[test]
    fn parses_claude_and_codex_payloads_and_serializes_blocks() {
        let raw = r#"{"session_id":"s1","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"},"permission_mode":"default"}"#;
        let ev = parse_host_payload("claude-code", "PreToolUse", raw);
        assert_eq!(ev.tool.as_deref(), Some("Bash"));
        assert_eq!(ev.args.as_deref(), Some("rm -rf /tmp/x"));

        let dec = PolicyDecision {
            band: Band::Block,
            actions: vec![MatchedAction {
                rule_id: "deny-destructive-shell".into(),
                action: RuleAction::GateDeny,
                message: "Blocked".into(),
                rewritten_args: None,
            }],
            observed_only: false,
        };
        let out = serialize_host_decision("claude-code", "PreToolUse", &dec);
        assert_eq!(out["hookSpecificOutput"]["permissionDecision"], "deny");

        let stop_out = serialize_host_decision("codex", "Stop", &dec);
        assert_eq!(stop_out["decision"], "block");
    }
}
