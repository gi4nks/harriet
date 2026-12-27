use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};
use tempfile::tempdir;

fn harriet_bin() -> &'static str {
    env!("CARGO_BIN_EXE_harriet")
}

fn run_harriet(home: &Path, cwd: &Path, args: &[&str], stdin_data: Option<&str>) -> Output {
    run_harriet_with_env(home, cwd, args, stdin_data, &[])
}

fn run_harriet_with_env(
    home: &Path,
    cwd: &Path,
    args: &[&str],
    stdin_data: Option<&str>,
    extra_env: &[(&str, &str)],
) -> Output {
    let mut cmd = Command::new(harriet_bin());
    for (key, _) in std::env::vars_os() {
        if let Some(key) = key.to_str() {
            if key.starts_with("HARRIET_") || key.starts_with("XDG_") {
                cmd.env_remove(key);
            }
        }
    }
    cmd.args(args)
        .current_dir(cwd)
        .env("HOME", home)
        .env("HARRIET_STATE_DIR", home.join("ledger"))
        .env("HARRIET_CACHE_DIR", home.join("cache"))
        .env("NO_COLOR", "1")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in extra_env {
        cmd.env(key, value);
    }
    if stdin_data.is_some() {
        cmd.stdin(Stdio::piped());
    } else {
        cmd.stdin(Stdio::null());
    }
    let mut child = cmd.spawn().expect("failed to spawn harriet");
    if let Some(input) = stdin_data {
        let mut sin = child.stdin.take().unwrap();
        sin.write_all(input.as_bytes()).unwrap();
    }
    child.wait_with_output().unwrap()
}

fn stdout_str(out: &Output) -> String {
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[test]
fn e2e_init_doctor_rules_lint_and_version() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    let init = run_harriet(
        home.path(),
        repo.path(),
        &[
            "init",
            "--host",
            "claude-code",
            "--presets",
            "safety,verification",
        ],
        None,
    );
    assert!(init.status.success());
    assert!(repo.path().join(".harriet.yaml").exists());

    // Refuse overwrite without --force
    let init_dup = run_harriet(home.path(), repo.path(), &["init"], None);
    assert!(!init_dup.status.success());

    let doc = run_harriet(home.path(), repo.path(), &["doctor"], None);
    assert!(doc.status.success());
    assert!(stdout_str(&doc).contains("0 lint issues"));

    let lint = run_harriet(home.path(), repo.path(), &["lint"], None);
    assert!(lint.status.success());

    let rules = run_harriet(home.path(), repo.path(), &["rules"], None);
    let r_out = stdout_str(&rules);
    assert!(r_out.contains("deny-destructive-shell"));
    assert!(r_out.contains("loop-break"));

    let ver = run_harriet(home.path(), repo.path(), &["version"], None);
    assert!(stdout_str(&ver).contains("mode:enforce"));
}

#[test]
fn e2e_on_blocks_destructive_commands_and_fails_open_on_bad_input() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    let bad_host = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "unknown", "PreToolUse"],
        Some("{}"),
    );
    assert!(bad_host.status.success());
    assert_eq!(stdout_str(&bad_host).trim(), "{}");

    let bad_json = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some("{invalid"),
    );
    assert!(bad_json.status.success());
    assert_eq!(stdout_str(&bad_json).trim(), "{}");

    let block = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some(r#"{"session_id":"s1","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#),
    );
    assert!(block.status.success());
    let v: Value = serde_json::from_str(&stdout_str(&block)).unwrap();
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");

    // Verify ledger & stats/status/log recorded the event
    let stats = run_harriet(home.path(), repo.path(), &["stats"], None);
    assert!(stdout_str(&stats).contains("blocks=1"));

    let status = run_harriet(
        home.path(),
        repo.path(),
        &["status", "--session", "s1"],
        None,
    );
    assert!(stdout_str(&status).contains("deny-destructive-shell"));

    let log = run_harriet(home.path(), repo.path(), &["log", "5"], None);
    assert!(stdout_str(&log).contains("deny-destructive-shell"));
}

#[test]
fn e2e_eval_lens_contract_and_observe_mode() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    let eval_block = run_harriet(
        home.path(),
        repo.path(),
        &[
            "eval",
            "--tool",
            "Bash",
            "--args",
            "git push --force origin main",
        ],
        None,
    );
    assert!(eval_block.status.success());
    let v: Value = serde_json::from_str(&stdout_str(&eval_block)).unwrap();
    assert_eq!(v["decision"], "block");
    assert_eq!(v["band"], "block");

    // HARRIET_MODE=observe downgrades band/decision to pass
    let out = Command::new(harriet_bin())
        .args([
            "eval",
            "--tool",
            "Bash",
            "--args",
            "git push --force origin main",
        ])
        .current_dir(repo.path())
        .env("HOME", home.path())
        .env("HARRIET_STATE_DIR", home.path().join("ledger"))
        .env("HARRIET_MODE", "observe")
        .output()
        .unwrap();
    assert!(out.status.success());
    let v_obs: Value = serde_json::from_str(&stdout_str(&out)).unwrap();
    assert_eq!(v_obs["decision"], "pass");
    assert_eq!(v_obs["band"], "pass");
}

#[test]
fn e2e_loop_break_triggers_after_three_identical_failures_even_with_bypass() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    let post_fail = r#"{"session_id":"loop-1","tool_name":"Bash","tool_input":{"command":"cargo test"},"tool_response":{"exit_code":1,"stderr":"assertion failed"}}"#;
    for _ in 0..3 {
        let r = run_harriet(
            home.path(),
            repo.path(),
            &["on", "--host", "codex", "PostToolUse"],
            Some(post_fail),
        );
        assert!(r.status.success());
    }

    // Even with permission_mode=bypassPermissions, loop-break MUST block!
    let pre = r#"{"session_id":"loop-1","tool_name":"Bash","tool_input":{"command":"cargo test"},"permission_mode":"bypassPermissions"}"#;
    let denied = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(pre),
    );
    assert!(denied.status.success());
    let v: Value = serde_json::from_str(&stdout_str(&denied)).unwrap();
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
    assert!(v["hookSpecificOutput"]["permissionDecisionReason"]
        .as_str()
        .unwrap()
        .contains("3x identical failure"));

    // Safety gates also remain unbypassable under bypassPermissions.
    let destructive_pre = r#"{"session_id":"safety-bypass","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"},"permission_mode":"bypassPermissions"}"#;
    let denied_destructive = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(destructive_pre),
    );
    assert!(denied_destructive.status.success());
    let v_destructive: Value = serde_json::from_str(&stdout_str(&denied_destructive)).unwrap();
    assert_eq!(
        v_destructive["hookSpecificOutput"]["permissionDecision"],
        "deny"
    );
    assert!(
        v_destructive["hookSpecificOutput"]["permissionDecisionReason"]
            .as_str()
            .unwrap()
            .contains("destructive command")
    );

    // Invalid regex in project .harriet.yaml causes `lint` to exit non-zero
    fs::write(
        repo.path().join(".harriet.yaml"),
        "version: 1\nrules:\n  - id: bad\n    when:\n      arg_match: \"[broken\"\n    then:\n      action: gate_deny\n",
    )
    .unwrap();
    let bad_lint = run_harriet(home.path(), repo.path(), &["lint"], None);
    assert!(!bad_lint.status.success());
}

#[test]
fn e2e_antigravity_opencode_and_pi_adapters() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    // Antigravity PreToolUse block
    let agy = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "antigravity", "PreToolUse"],
        Some(
            r#"{"session_id":"agy-1","tool_name":"Read","tool_input":{"file_path":".env.local"}}"#,
        ),
    );
    assert!(agy.status.success());
    let agy_v: Value = serde_json::from_str(&stdout_str(&agy)).unwrap();
    assert_eq!(agy_v["hookSpecificOutput"]["permissionDecision"], "deny");

    // OpenCode canonical JSON output
    let oc = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(
            r#"{"session_id":"oc-1","tool_name":"Bash","tool_input":{"command":"git reset --hard HEAD"}}"#,
        ),
    );
    assert!(oc.status.success());
    let oc_v: Value = serde_json::from_str(&stdout_str(&oc)).unwrap();
    assert_eq!(oc_v["decision"], "block");
    assert_eq!(oc_v["band"], "block");

    // Pi canonical JSON output (safe pass)
    let pi = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "pi", "PreToolUse"],
        Some(r#"{"session_id":"pi-1","tool_name":"Bash","tool_input":{"command":"cargo test"}}"#),
    );
    assert!(pi.status.success());
    assert_eq!(stdout_str(&pi).trim(), "{}");
}

#[test]
fn e2e_post_tool_success_resets_loop_break_and_prompt_nudge_works() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    // 2 identical failures followed by a success resets the failure streak
    let post_fail = r#"{"session_id":"reset-1","tool_name":"Bash","tool_input":{"command":"cargo test"},"tool_response":{"exit_code":1,"stderr":"err"}}"#;
    let post_ok = r#"{"session_id":"reset-1","tool_name":"Bash","tool_input":{"command":"cargo test"},"tool_response":{"exit_code":0,"stderr":""}}"#;
    for payload in [post_fail, post_fail, post_ok, post_fail] {
        assert!(run_harriet(
            home.path(),
            repo.path(),
            &["on", "--host", "codex", "PostToolUse"],
            Some(payload),
        )
        .status
        .success());
    }

    // Streak is only 1 now, so PreToolUse passes
    let pre = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"reset-1","tool_name":"Bash","tool_input":{"command":"cargo test"}}"#,
        ),
    );
    assert_eq!(stdout_str(&pre).trim(), "{}");

    // Clarify preset triggers nudge on short deictic prompt
    fs::write(
        repo.path().join(".harriet.yaml"),
        "version: 1\nextends:\n  - clarify\n",
    )
    .unwrap();
    let eval_nudge = run_harriet(
        home.path(),
        repo.path(),
        &["eval", "--event", "prompt", "--prompt", "fix this"],
        None,
    );
    let nv: Value = serde_json::from_str(&stdout_str(&eval_nudge)).unwrap();
    assert_eq!(nv["band"], "nudge");
    assert_eq!(nv["decision"], "pass");
}

#[test]
fn e2e_init_json_format_and_force_overwrite() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    let init = run_harriet(
        home.path(),
        repo.path(),
        &["init", "--format", "json", "--presets", "safety"],
        None,
    );
    assert!(init.status.success());
    assert!(repo.path().join(".harriet.json").exists());

    let forced = run_harriet(
        home.path(),
        repo.path(),
        &[
            "init",
            "--format",
            "json",
            "--presets",
            "safety,clarify",
            "--force",
        ],
        None,
    );
    assert!(forced.status.success());
    let content = fs::read_to_string(repo.path().join(".harriet.json")).unwrap();
    assert!(content.contains("clarify"));
}

#[test]
fn e2e_nudge_dedup_per_facts_rerfires_after_new_edits() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["init", "--host", "claude-code", "--presets", "verification"],
        None
    )
    .status
    .success());

    let pre = |tool: &str, path: &str| {
        format!(
            r#"{{"session_id":"dd-1","tool_name":"{tool}","tool_input":{{"file_path":"{path}"}}}}"#
        )
    };

    // First edit: no pending edits yet -> pass
    let r1 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(&pre("Edit", "src/a.rs")),
    );
    assert_eq!(stdout_str(&r1).trim(), "{}");

    // Second edit: edits_since_test=1 -> test-after-edits nudges
    let r2 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(&pre("Edit", "src/b.rs")),
    );
    let v2: Value = serde_json::from_str(&stdout_str(&r2)).unwrap();
    assert_eq!(v2["band"], "nudge");
    assert_eq!(v2["actions"][0]["ruleId"], "test-after-edits");

    // Non-edit event: ets bumped by the previous edit's ledger row -> new bucket, nudge re-fires
    let ls = r#"{"session_id":"dd-1","tool_name":"Bash","tool_input":{"command":"ls"}}"#;
    let r3 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(ls),
    );
    let v3: Value = serde_json::from_str(&stdout_str(&r3)).unwrap();
    assert_eq!(v3["band"], "nudge");

    // Same fact bucket again (no new edits) -> stays deduplicated
    let r4 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(ls),
    );
    assert_eq!(stdout_str(&r4).trim(), "{}");

    // New edit (ets bumps again) -> nudge re-fires on the following event
    let r5 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(&pre("Edit", "src/c.rs")),
    );
    // The edit itself evaluates against the same bucket (its row lands after eval),
    // so it stays deduped; the next non-edit event sees ets bumped and nudges again.
    assert_eq!(stdout_str(&r5).trim(), "{}");
    let r6 = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(ls),
    );
    let v6: Value = serde_json::from_str(&stdout_str(&r6)).unwrap();
    assert_eq!(v6["band"], "nudge");
    assert_eq!(v6["actions"][0]["ruleId"], "test-after-edits");

    // A passing test command resets edits_since_test -> no nudge until new edits
    let reset = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "opencode", "PreToolUse"],
        Some(r#"{"session_id":"dd-1","tool_name":"Bash","tool_input":{"command":"cargo test"}}"#),
    );
    assert_eq!(stdout_str(&reset).trim(), "{}");
}

#[test]
fn e2e_strict_schema_rejects_typos_and_post_compact_restores_open_state() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    // Trigger a block in session s-compact, then call PostCompact -> restores open_state
    let block = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"s-compact","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
        ),
    );
    assert!(block.status.success());

    let compact = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PostCompact"],
        Some(r#"{"session_id":"s-compact"}"#),
    );
    assert!(compact.status.success());
    let cv: Value = serde_json::from_str(&stdout_str(&compact)).unwrap();
    let ctx = cv["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(ctx.contains("deny-destructive-shell"));

    // Restoration is auditable and does not accumulate in open state (band=pass).
    let log = run_harriet(home.path(), repo.path(), &["log", "10", "--json"], None);
    let rows: Vec<Value> = serde_json::from_str(&stdout_str(&log)).unwrap();
    let restore = rows
        .iter()
        .find(|r| r["rule_id"] == "open-state-restore")
        .expect("open-state-restore ledger row");
    assert_eq!(restore["band"], "pass");
    assert_eq!(restore["action"], "inject_context");
    assert_eq!(restore["bytes_injected"], ctx.len());

    // Typo in .harriet.yaml must fail `doctor`/`lint`, while `on` still fails open `{}`
    fs::write(
        repo.path().join(".harriet.yaml"),
        "version: 1\nrules:\n  - id: typo\n    when:\n      arg_matches: foo\n    then:\n      action: gate_deny\n",
    )
    .unwrap();
    assert!(!run_harriet(home.path(), repo.path(), &["doctor"], None)
        .status
        .success());
    let fail_open = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some("{}"),
    );
    assert!(fail_open.status.success());
    assert_eq!(stdout_str(&fail_open).trim(), "{}");

    // Unknown preset must fail config resolution (fail-closed), while `on` still fails open
    fs::write(
        repo.path().join(".harriet.yaml"),
        "version: 1\nextends:\n  - not-a-preset\n",
    )
    .unwrap();
    for cmd in [
        &["doctor"][..],
        &["lint"][..],
        &["rules"][..],
        &["status"][..],
        &["log"][..],
        &["stats"][..],
        &["version"][..],
    ] {
        let out = run_harriet(home.path(), repo.path(), cmd, None);
        assert!(
            !out.status.success(),
            "{} should fail on unknown preset",
            cmd[0]
        );
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            stderr.contains("Unknown preset `not-a-preset`"),
            "{} stderr: {}",
            cmd[0],
            stderr
        );
        if !matches!(cmd[0], "doctor") {
            assert!(
                stdout_str(&out).is_empty(),
                "{} should emit no stdout on config error",
                cmd[0]
            );
        }
    }
    let preset_fail_open = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"s-bad-preset","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
        ),
    );
    assert!(preset_fail_open.status.success());
    assert_eq!(stdout_str(&preset_fail_open).trim(), "{}");
    let err = String::from_utf8_lossy(&preset_fail_open.stderr);
    assert!(err.contains("Unknown preset `not-a-preset`"));
    assert!(err.contains("failing open"));

    // Open-state restoration respects nudgeBudgetBytes on UTF-8 char boundaries.
    let budget_home = tempdir().unwrap();
    let budget_repo = tempdir().unwrap();
    fs::write(
        budget_repo.path().join(".harriet.yaml"),
        r#"version: 1
extends: []
limits:
  nudgeBudgetBytes: 20
rules:
  - id: "blocco-🔥-distruttivo"
    when:
      tool: Bash
      arg_match: "rm -rf"
    then:
      action: gate_deny
      reason: "blocked"
"#,
    )
    .unwrap();
    let b_block = run_harriet(
        budget_home.path(),
        budget_repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"s-budget","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
        ),
    );
    let bb: Value = serde_json::from_str(&stdout_str(&b_block)).unwrap();
    assert_eq!(bb["hookSpecificOutput"]["permissionDecision"], "deny");
    let b_compact = run_harriet(
        budget_home.path(),
        budget_repo.path(),
        &["on", "--host", "codex", "PostCompact"],
        Some(r#"{"session_id":"s-budget"}"#),
    );
    let bv: Value = serde_json::from_str(&stdout_str(&b_compact)).unwrap();
    let bctx = bv["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .unwrap();
    assert_eq!(bctx, "- [block] blocco-");
    assert!(bctx.len() <= 20);
    let b_log = run_harriet(
        budget_home.path(),
        budget_repo.path(),
        &["log", "10", "--json"],
        None,
    );
    let b_rows: Vec<Value> = serde_json::from_str(&stdout_str(&b_log)).unwrap();
    let b_restore = b_rows
        .iter()
        .find(|r| r["rule_id"] == "open-state-restore")
        .expect("budgeted open-state-restore ledger row");
    assert_eq!(b_restore["bytes_injected"], bctx.len());

    // Observe mode skips open-state restoration injection entirely.
    let obs_home = tempdir().unwrap();
    let obs_repo = tempdir().unwrap();
    let obs_block = run_harriet(
        obs_home.path(),
        obs_repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"s-observe","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
        ),
    );
    let ob: Value = serde_json::from_str(&stdout_str(&obs_block)).unwrap();
    assert_eq!(ob["hookSpecificOutput"]["permissionDecision"], "deny");
    fs::write(
        obs_repo.path().join(".harriet.yaml"),
        "version: 1\nmode: observe\nextends: []\n",
    )
    .unwrap();
    let obs_compact = run_harriet(
        obs_home.path(),
        obs_repo.path(),
        &["on", "--host", "codex", "PostCompact"],
        Some(r#"{"session_id":"s-observe"}"#),
    );
    assert!(obs_compact.status.success());
    assert_eq!(stdout_str(&obs_compact).trim(), "{}");
    let obs_log = run_harriet(
        obs_home.path(),
        obs_repo.path(),
        &["log", "20", "--json"],
        None,
    );
    let obs_rows: Vec<Value> = serde_json::from_str(&stdout_str(&obs_log)).unwrap();
    assert!(obs_rows
        .iter()
        .all(|r| r["rule_id"] != "open-state-restore"));

    // gate_rewrite misconfigurations emit stderr diagnostics without changing stdout decisions.
    let rw_home = tempdir().unwrap();
    let rw_repo = tempdir().unwrap();
    fs::write(
        rw_repo.path().join(".harriet.yaml"),
        r#"version: 1
extends: []
rules:
  - id: rw-no-pattern
    when: { tool: Bash, arg_match: "no-pattern" }
    then: { action: gate_rewrite, reason: "no-pattern", rewrite_replace: "x" }
  - id: rw-empty-pattern
    when: { tool: Bash, arg_match: "empty-pattern" }
    then: { action: gate_rewrite, reason: "empty-pattern", rewrite_pattern: "", rewrite_replace: "x" }
  - id: rw-no-replace
    when: { tool: Bash, arg_match: "no-replace" }
    then: { action: gate_rewrite, reason: "no-replace", rewrite_pattern: "no-replace" }
  - id: rw-empty-replace
    when: { tool: Bash, arg_match: "empty-replace" }
    then: { action: gate_rewrite, reason: "empty-replace", rewrite_pattern: "empty-replace", rewrite_replace: "" }
  - id: rw-invalid-regex
    when: { tool: Bash, arg_match: "invalid-regex" }
    then: { action: gate_rewrite, reason: "invalid-regex", rewrite_pattern: "[broken", rewrite_replace: "x" }
  - id: rw-no-args
    when: { tool: Read }
    then: { action: gate_rewrite, reason: "no-args", rewrite_pattern: "foo", rewrite_replace: "bar" }
  - id: rw-ok
    when: { tool: Bash, arg_match: "ok-rewrite" }
    then: { action: gate_rewrite, reason: "ok-rewrite", rewrite_pattern: "ok-rewrite", rewrite_replace: "rewritten" }
"#,
    )
    .unwrap();

    for (stdin_data, expected_diagnostic) in [
        (
            r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run no-pattern"}}"#,
            "gate_rewrite rule `rw-no-pattern` has no rewrite_pattern",
        ),
        (
            r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run empty-pattern"}}"#,
            "gate_rewrite rule `rw-empty-pattern` has no rewrite_pattern",
        ),
        (
            r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run no-replace"}}"#,
            "gate_rewrite rule `rw-no-replace` has no rewrite_replace",
        ),
        (
            r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run empty-replace"}}"#,
            "gate_rewrite rule `rw-empty-replace` has no rewrite_replace",
        ),
        (
            r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run invalid-regex"}}"#,
            "gate_rewrite rule `rw-invalid-regex` has invalid rewrite_pattern `[broken`",
        ),
        (
            r#"{"session_id":"rw","tool_name":"Read"}"#,
            "gate_rewrite rule `rw-no-args` has no tool args",
        ),
    ] {
        let out = run_harriet(
            rw_home.path(),
            rw_repo.path(),
            &["on", "--host", "codex", "PreToolUse"],
            Some(stdin_data),
        );
        assert!(out.status.success());
        // stdout stays unchanged (no updatedInput); only stderr reveals the misconfiguration.
        assert_eq!(stdout_str(&out).trim(), "{}");
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(err.contains(expected_diagnostic), "stderr: {}", err);
    }

    let rw_ok = run_harriet(
        rw_home.path(),
        rw_repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(r#"{"session_id":"rw","tool_name":"Bash","tool_input":{"command":"run ok-rewrite"}}"#),
    );
    let rw_ok_v: Value = serde_json::from_str(&stdout_str(&rw_ok)).unwrap();
    assert_eq!(
        rw_ok_v["hookSpecificOutput"]["updatedInput"]["command"],
        "run rewritten"
    );
    assert!(!String::from_utf8_lossy(&rw_ok.stderr).contains("gate_rewrite rule"));

    // Ledger append failures surface on stderr while stdout hooks keep failing open.
    let append_home = tempdir().unwrap();
    let append_repo = tempdir().unwrap();
    let day = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        / 86_400;
    fs::create_dir_all(
        append_home
            .path()
            .join("ledger")
            .join(format!("day-{}.jsonl", day)),
    )
    .unwrap();
    for (event, stdin_data, expected_stdout) in [
        (
            "PreToolUse",
            r#"{"session_id":"s-append","tool_name":"Bash","tool_input":{"command":"echo hi"}}"#,
            "{}",
        ),
        (
            "PreToolUse",
            r#"{"session_id":"s-append","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
            "deny",
        ),
        (
            "PostToolUse",
            r#"{"session_id":"s-append","tool_name":"Bash","tool_input":{"command":"echo hi"},"tool_response":{"exit_code":0}}"#,
            "{}",
        ),
    ] {
        let out = run_harriet(
            append_home.path(),
            append_repo.path(),
            &["on", "--host", "codex", event],
            Some(stdin_data),
        );
        assert!(out.status.success());
        let out_str = stdout_str(&out);
        if expected_stdout == "deny" {
            let v: Value = serde_json::from_str(&out_str).unwrap();
            assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
        } else {
            assert_eq!(out_str.trim(), expected_stdout);
        }
        let err = String::from_utf8_lossy(&out.stderr);
        assert!(err.contains("ledger append failed"), "stderr: {}", err);
    }
}

#[test]
fn e2e_path_glob_protection_gate_rewrite_and_declarative_rule_test() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    fs::write(
        repo.path().join(".harriet.yaml"),
        r#"version: 1
extends: []
rules:
  - id: protect-migrations
    when:
      tool: Edit
      path_glob: "migrations/**"
    then:
      action: gate_deny
      reason: "Do not edit existing migrations"
  - id: safe-force-push
    when:
      tool: Bash
      arg_match: "git\\s+push\\s+--force\\b"
    then:
      action: gate_rewrite
      reason: "Rewritten to --force-with-lease"
      rewrite_pattern: "--force\\b"
      rewrite_replace: "--force-with-lease"
"#,
    )
    .unwrap();

    // Test path_glob block
    let edit_block = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some(
            r#"{"session_id":"p1","tool_name":"Edit","tool_input":{"file_path":"migrations/001.sql"}}"#,
        ),
    );
    let eb: Value = serde_json::from_str(&stdout_str(&edit_block)).unwrap();
    assert_eq!(eb["hookSpecificOutput"]["permissionDecision"], "deny");

    // Absolute cwd-prefixed and backslash paths must not bypass path_glob.
    let abs_path = format!("{}/migrations/001.sql", repo.path().display());
    let edit_abs = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some(
            &serde_json::json!({
                "session_id": "p1",
                "tool_name": "Edit",
                "tool_input": { "file_path": abs_path }
            })
            .to_string(),
        ),
    );
    let ea: Value = serde_json::from_str(&stdout_str(&edit_abs)).unwrap();
    assert_eq!(ea["hookSpecificOutput"]["permissionDecision"], "deny");

    let win_path = format!("{}\\migrations\\001.sql", repo.path().display());
    let edit_win = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some(
            &serde_json::json!({
                "session_id": "p1",
                "tool_name": "Edit",
                "tool_input": { "file_path": win_path }
            })
            .to_string(),
        ),
    );
    let ew: Value = serde_json::from_str(&stdout_str(&edit_win)).unwrap();
    assert_eq!(ew["hookSpecificOutput"]["permissionDecision"], "deny");

    // An absolute cwd-prefixed paths.source pattern must still derive
    // source_touched and trigger verification nudges.
    let src_repo = tempdir().unwrap();
    assert!(Command::new("git")
        .args(["init", "-q"])
        .current_dir(src_repo.path())
        .status()
        .unwrap()
        .success());
    fs::create_dir(src_repo.path().join("src")).unwrap();
    fs::write(src_repo.path().join("src/main.rs"), "fn main() {}\n").unwrap();
    let abs_src_glob = format!("{}/src/**", src_repo.path().display());
    fs::write(
        src_repo.path().join(".harriet.yaml"),
        format!(
            "version: 1\nextends: []\npaths:\n  source:\n    - {}\nrules:\n  - id: verify-absolute-source\n    when:\n      event: Stop\n      verification_missing: true\n    then:\n      action: inject_nudge\n      reason: \"Run tests for absolute-path source edits\"\n",
            serde_json::to_string(&abs_src_glob).unwrap()
        ),
    )
    .unwrap();
    let stop_abs = run_harriet(
        home.path(),
        src_repo.path(),
        &["on", "--host", "claude-code", "Stop"],
        Some(r#"{"session_id":"p-abs"}"#),
    );
    let sa: Value = serde_json::from_str(&stdout_str(&stop_abs)).unwrap();
    assert!(sa["hookSpecificOutput"]["additionalContext"]
        .as_str()
        .is_some_and(|s| s.contains("Run tests for absolute-path source edits")));

    // Test gate_rewrite updatedInput
    let rw = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "claude-code", "PreToolUse"],
        Some(
            r#"{"session_id":"p1","tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}"#,
        ),
    );
    let rw_v: Value = serde_json::from_str(&stdout_str(&rw)).unwrap();
    assert_eq!(
        rw_v["hookSpecificOutput"]["updatedInput"]["command"],
        "git push --force-with-lease origin main"
    );

    // Test declarative `harriet test`
    fs::write(
        repo.path().join(".harriet-tests.yaml"),
        r#"cases:
  - name: blocks migration edit
    tool: Edit
    args: "migrations/002.sql"
    expect_band: block
    expect_rule: protect-migrations
  - name: rewrites force push
    tool: Bash
    args: "git push --force origin main"
    expect_band: nudge
    expect_rule: safe-force-push
    expect_rewrite: "git push --force-with-lease origin main"
  - name: allows normal edit
    tool: Edit
    args: "src/main.rs"
    expect_band: pass
"#,
    )
    .unwrap();
    let rt = run_harriet(home.path(), repo.path(), &["test"], None);
    assert!(rt.status.success());
    assert!(stdout_str(&rt).contains("3 passed, 0 failed"));
}

#[test]
fn e2e_install_uninstall_explain_and_log_filters_prune() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();

    // Safe install & uninstall preserving unrelated hooks (including substring lookalikes)
    let hooks_path = home.path().join("codex-hooks.json");
    fs::write(
        &hooks_path,
        r#"{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"other-tool.sh"},{"type":"command","command":"echo 'harriet on --host codex Stop'"}]}]}}"#,
    )
    .unwrap();
    let target_str = hooks_path.to_str().unwrap();

    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["install", "--host", "codex", "--target", target_str],
        None
    )
    .status
    .success());
    let installed_raw = fs::read_to_string(&hooks_path).unwrap();
    let installed: Value = serde_json::from_str(&installed_raw).unwrap();
    assert_eq!(installed["hooks"]["Stop"].as_array().unwrap().len(), 2);

    // Installing twice is idempotent
    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["install", "--host", "codex", "--target", target_str],
        None
    )
    .status
    .success());
    assert_eq!(fs::read_to_string(&hooks_path).unwrap(), installed_raw);

    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["uninstall", "--host", "codex", "--target", target_str],
        None
    )
    .status
    .success());
    let uninstalled: Value =
        serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
    let stop = uninstalled["hooks"]["Stop"].as_array().unwrap();
    assert_eq!(stop.len(), 1);
    assert_eq!(stop[0]["hooks"].as_array().unwrap().len(), 2);
    assert_eq!(stop[0]["hooks"][0]["command"], "other-tool.sh");
    assert_eq!(
        stop[0]["hooks"][1]["command"],
        "echo 'harriet on --host codex Stop'"
    );

    // Foreign opencode/pi shim: refuse install and uninstall without --force
    let shim = repo
        .path()
        .join(".opencode")
        .join("plugins")
        .join("harriet.ts");
    let foreign = "// hand-written plugin\nexport function runHarriet() { return {}; }\n";
    fs::create_dir_all(shim.parent().unwrap()).unwrap();
    fs::write(&shim, foreign).unwrap();
    let shim_str = shim.to_str().unwrap();

    let blocked_install = run_harriet(
        home.path(),
        repo.path(),
        &["install", "--host", "opencode", "--target", shim_str],
        None,
    );
    assert!(!blocked_install.status.success());
    assert_eq!(fs::read_to_string(&shim).unwrap(), foreign);

    let blocked_uninstall = run_harriet(
        home.path(),
        repo.path(),
        &["uninstall", "--host", "opencode", "--target", shim_str],
        None,
    );
    assert!(!blocked_uninstall.status.success());
    assert_eq!(fs::read_to_string(&shim).unwrap(), foreign);

    // --force replaces the foreign shim and uninstall removes the generated shim
    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["install", "--host", "opencode", "--target", shim_str, "--force"],
        None
    )
    .status
    .success());
    assert!(fs::read_to_string(&shim)
        .unwrap()
        .contains("Generated by harriet install"));
    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["install", "--host", "opencode", "--target", shim_str],
        None
    )
    .status
    .success());
    assert!(run_harriet(
        home.path(),
        repo.path(),
        &["uninstall", "--host", "opencode", "--target", shim_str],
        None
    )
    .status
    .success());
    assert!(!shim.exists());

    // Symlinked shim and host config targets are refused without being replaced or followed.
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        let shim_real = repo.path().join("pi-shim-real.ts");
        let shim_link = repo
            .path()
            .join(".pi")
            .join("extensions")
            .join("harriet.ts");
        fs::create_dir_all(shim_link.parent().unwrap()).unwrap();
        fs::write(&shim_real, "// Generated by harriet install --host pi\n").unwrap();
        symlink(&shim_real, &shim_link).unwrap();
        let shim_link_str = shim_link.to_str().unwrap();
        for args in [
            vec![
                "install",
                "--host",
                "pi",
                "--target",
                shim_link_str,
                "--force",
            ],
            vec!["uninstall", "--host", "pi", "--target", shim_link_str],
        ] {
            let out = run_harriet(home.path(), repo.path(), &args, None);
            assert!(
                !out.status.success(),
                "expected symlink refusal for {args:?}"
            );
            assert!(
                String::from_utf8_lossy(&out.stderr).contains("Refusing to use symlinked target"),
                "unexpected stderr: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            assert!(fs::symlink_metadata(&shim_link)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(
                fs::read_to_string(&shim_real).unwrap(),
                "// Generated by harriet install --host pi\n"
            );
        }

        let hooks_real = home.path().join("codex-hooks-real.json");
        let hooks_link = home.path().join("codex-hooks-link.json");
        let hooks_original = r#"{"hooks":{"Stop":[]}}"#;
        fs::write(&hooks_real, hooks_original).unwrap();
        symlink(&hooks_real, &hooks_link).unwrap();
        let hooks_link_str = hooks_link.to_str().unwrap();
        for args in [
            vec!["install", "--host", "codex", "--target", hooks_link_str],
            vec!["uninstall", "--host", "codex", "--target", hooks_link_str],
        ] {
            let out = run_harriet(home.path(), repo.path(), &args, None);
            assert!(
                !out.status.success(),
                "expected symlink refusal for {args:?}"
            );
            assert!(
                String::from_utf8_lossy(&out.stderr).contains("Refusing to use symlinked target"),
                "unexpected stderr: {}",
                String::from_utf8_lossy(&out.stderr)
            );
            assert!(fs::symlink_metadata(&hooks_link)
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(fs::read_to_string(&hooks_real).unwrap(), hooks_original);
        }
    }

    // Explain rule & eval --explain
    let exp = run_harriet(
        home.path(),
        repo.path(),
        &[
            "explain",
            "deny-destructive-shell",
            "--tool",
            "Bash",
            "--args",
            "rm -rf /tmp/x",
        ],
        None,
    );
    assert!(exp.status.success());
    assert!(stdout_str(&exp).contains("✓ tool=Bash"));

    let eval_exp = run_harriet(
        home.path(),
        repo.path(),
        &[
            "eval",
            "--explain",
            "--tool",
            "Bash",
            "--args",
            "rm -rf /tmp/x",
        ],
        None,
    );
    assert!(eval_exp.status.success());
    assert!(stdout_str(&eval_exp).contains("Decision:"));

    // All 17 RuleWhen fields are explained by both `explain` and `eval --explain`
    fs::create_dir_all(repo.path().join("docs").join("specs")).unwrap();
    fs::write(
        repo.path().join(".harriet.yaml"),
        r#"version: 1
extends:
  - safety
rules:
  - id: explain-all-fields
    when:
      event: PreToolUse
      tool: Bash
      arg_match: "cargo\\s+test"
      path_glob: "**"
      same_failure_gte: 0
      edits_since_test_gte: 0
      completion_claim: false
      verification_missing: false
      source_touched: false
      substantive: false
      tests_untouched: false
      specs_present: true
      specs_untouched: false
      changelog_untouched: false
      intent: "fix|refactor"
      prompt_tokens_lte: 8
      prompt_has_deictic: true
    then:
      action: log_only
"#,
    )
    .unwrap();
    let all_exp = run_harriet(
        home.path(),
        repo.path(),
        &[
            "explain",
            "explain-all-fields",
            "--tool",
            "Bash",
            "--args",
            "cargo test",
            "--prompt",
            "fix this",
        ],
        None,
    );
    assert!(all_exp.status.success());
    let all_exp_out = stdout_str(&all_exp);
    let condition_lines: Vec<&str> = all_exp_out
        .lines()
        .filter(|l| l.starts_with("  ✓") || l.starts_with("  ✗"))
        .collect();
    assert_eq!(condition_lines.len(), 17, "{all_exp_out}");
    assert!(
        condition_lines.iter().all(|l| l.starts_with("  ✓")),
        "{all_exp_out}"
    );
    for field in [
        "tests_untouched=false",
        "specs_present=true",
        "specs_untouched=false",
        "changelog_untouched=false",
        "prompt_tokens_lte=8 (actual=2)",
        "prompt_has_deictic=true",
    ] {
        assert!(
            all_exp_out.contains(field),
            "missing {field}: {all_exp_out}"
        );
    }

    let all_eval_exp = run_harriet(
        home.path(),
        repo.path(),
        &[
            "eval",
            "--explain",
            "--event",
            "PreToolUse",
            "--tool",
            "Bash",
            "--args",
            "cargo test",
            "--prompt",
            "fix this",
        ],
        None,
    );
    assert!(all_eval_exp.status.success());
    let all_eval_out = stdout_str(&all_eval_exp);
    assert!(
        all_eval_out.contains("✓ specs_present=true"),
        "{all_eval_out}"
    );
    assert!(
        all_eval_out.contains("✓ tests_untouched=false"),
        "{all_eval_out}"
    );
    assert!(
        all_eval_out.contains("✓ prompt_tokens_lte=8 (actual=2)"),
        "{all_eval_out}"
    );
    assert!(
        all_eval_out.contains("✓ prompt_has_deictic=true"),
        "{all_eval_out}"
    );

    // Filtered JSON log & prune
    let _ = run_harriet(
        home.path(),
        repo.path(),
        &["on", "--host", "codex", "PreToolUse"],
        Some(
            r#"{"session_id":"log-s1","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
        ),
    );
    let log_json = run_harriet(
        home.path(),
        repo.path(),
        &["log", "--session", "log-s1", "--band", "block", "--json"],
        None,
    );
    let rows: Value = serde_json::from_str(&stdout_str(&log_json)).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);

    // Create an old ledger file and prune it
    fs::write(home.path().join("ledger/day-1.jsonl"), "").unwrap();
    let pruned = run_harriet(home.path(), repo.path(), &["log", "--prune", "30"], None);
    assert!(pruned.status.success());
    assert!(stdout_str(&pruned).contains("Pruned 1"));

    // Corrupt ledger line: warn on stderr, clean JSON stdout, valid rows survive.
    let shard = home.path().join("ledger").join(format!(
        "day-{}.jsonl",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            / 86_400
    ));
    let mut shard_contents = fs::read_to_string(&shard).unwrap_or_default();
    shard_contents.push_str("{corrupt json line\n");
    shard_contents.push_str(
        r#"{"schema_version":1,"ts":"1700000000","host":"codex","session":"corrupt-line-session","event":"PreToolUse","band":"pass","action":"allow","bytes_injected":0}"#,
    );
    shard_contents.push('\n');
    fs::write(&shard, shard_contents).unwrap();
    let corrupt_log = run_harriet(
        home.path(),
        repo.path(),
        &["log", "--session", "corrupt-line-session", "--json"],
        None,
    );
    assert!(corrupt_log.status.success());
    let corrupt_stderr = String::from_utf8_lossy(&corrupt_log.stderr);
    assert!(
        corrupt_stderr.contains("skipping corrupt ledger line in"),
        "unexpected stderr: {corrupt_stderr}"
    );
    let corrupt_rows: Value = serde_json::from_str(&stdout_str(&corrupt_log)).unwrap();
    assert_eq!(corrupt_rows.as_array().unwrap().len(), 1);
    assert_eq!(corrupt_rows[0]["session"], "corrupt-line-session");
    assert_eq!(corrupt_rows[0]["band"], "pass");
}

#[test]
fn e2e_repo_config_doctor_reports_active_preset_rules() {
    let home = tempdir().unwrap();
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"));

    let doc = run_harriet(home.path(), repo_root, &["doctor"], None);
    assert!(doc.status.success());
    let doc_out = stdout_str(&doc);
    let active_rules = doc_out
        .lines()
        .find_map(|line| line.trim().strip_prefix("rules:"))
        .and_then(|rest| rest.split_whitespace().next())
        .and_then(|count| count.parse::<usize>().ok())
        .expect("doctor should report an active rules count");
    assert!(
        active_rules > 0,
        "doctor reported no active rules: {doc_out}"
    );
    assert!(doc_out.contains("0 lint issues"), "{doc_out}");
    assert!(
        !doc_out.contains("warning:"),
        "unexpected config warning: {doc_out}"
    );

    let rules = run_harriet(home.path(), repo_root, &["rules"], None);
    assert!(rules.status.success());
    let rules_out = stdout_str(&rules);
    assert!(rules_out.contains("deny-destructive-shell"), "{rules_out}");
    assert!(rules_out.contains("loop-break"), "{rules_out}");
}

#[test]
fn e2e_unknown_harriet_mode_diagnoses_and_fails_open() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();
    let payload =
        r#"{"session_id":"mode-1","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#;

    let mut child = Command::new(harriet_bin())
        .args(["on", "--host", "claude-code", "PreToolUse"])
        .current_dir(repo.path())
        .env("HOME", home.path())
        .env("HARRIET_STATE_DIR", home.path().join("ledger"))
        .env("HARRIET_CACHE_DIR", home.path().join("cache"))
        .env("HARRIET_MODE", "bogus")
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(payload.as_bytes())
        .unwrap();
    let bad = child.wait_with_output().unwrap();
    assert!(bad.status.success());
    assert_eq!(stdout_str(&bad).trim(), "{}");
    let stderr = String::from_utf8_lossy(&bad.stderr);
    assert!(
        stderr.contains("Unknown HARRIET_MODE `bogus` (valid: enforce, observe)"),
        "unexpected stderr: {stderr}"
    );

    // Valid HARRIET_MODE=observe still downgrades blocks to pass.
    let observed = Command::new(harriet_bin())
        .args([
            "eval",
            "--tool",
            "Bash",
            "--args",
            "git push --force origin main",
        ])
        .current_dir(repo.path())
        .env("HOME", home.path())
        .env("HARRIET_STATE_DIR", home.path().join("ledger"))
        .env("HARRIET_MODE", "observe")
        .output()
        .unwrap();
    assert!(observed.status.success());
    let v: Value = serde_json::from_str(&stdout_str(&observed)).unwrap();
    assert_eq!(v["decision"], "pass");

    // Explicit config mode wins over HARRIET_MODE=enforce.
    fs::write(
        repo.path().join(".harriet.yaml"),
        "version: 1\nmode: observe\n",
    )
    .unwrap();
    let enforced = Command::new(harriet_bin())
        .args([
            "eval",
            "--tool",
            "Bash",
            "--args",
            "git push --force origin main",
        ])
        .current_dir(repo.path())
        .env("HOME", home.path())
        .env("HARRIET_STATE_DIR", home.path().join("ledger"))
        .env("HARRIET_MODE", "enforce")
        .output()
        .unwrap();
    assert!(enforced.status.success());
    let v_enforced: Value = serde_json::from_str(&stdout_str(&enforced)).unwrap();
    assert_eq!(v_enforced["decision"], "pass");
}

#[test]
fn e2e_doctor_reports_shadowed_config_candidates() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();
    let global_dir = home.path().join(".config").join("harriet");
    fs::create_dir_all(&global_dir).unwrap();

    let global_selected = global_dir.join("config.yaml");
    let global_shadowed = global_dir.join("config.yml");
    fs::write(&global_selected, "version: 1\nmode: observe\n").unwrap();
    fs::write(&global_shadowed, "version: 1\nmode: enforce\n").unwrap();

    let project_selected = repo.path().join(".harriet.yaml");
    let project_shadowed = repo.path().join("rules.yaml");
    fs::write(
        &project_selected,
        "version: 1\nextends: []\nrules:\n  - id: selected-rule\n    when:\n      tool: Bash\n    then:\n      action: log_only\n",
    )
    .unwrap();
    fs::write(
        &project_shadowed,
        "version: 1\nextends: []\nrules:\n  - id: shadowed-rule\n    when:\n      tool: Bash\n    then:\n      action: log_only\n",
    )
    .unwrap();

    let doc = run_harriet(home.path(), repo.path(), &["doctor"], None);
    assert!(doc.status.success());
    let doc_out = stdout_str(&doc);
    assert!(doc_out.contains("mode:       Observe"), "{doc_out}");
    assert!(
        doc_out.contains(&format!(
            "Shadowed config ignored: {} (using {})",
            global_shadowed.display(),
            global_selected.display()
        )),
        "{doc_out}"
    );
    assert!(
        doc_out.contains(&format!(
            "Shadowed config ignored: {} (using {})",
            project_shadowed.display(),
            project_selected.display()
        )),
        "{doc_out}"
    );

    let rules = run_harriet(home.path(), repo.path(), &["rules"], None);
    assert!(rules.status.success());
    let rules_out = stdout_str(&rules);
    assert!(rules_out.contains("selected-rule"), "{rules_out}");
    assert!(!rules_out.contains("shadowed-rule"), "{rules_out}");
}

#[test]
fn e2e_log_level_filters_stderr_diagnostics_and_keeps_stdout_clean() {
    let home = tempdir().unwrap();
    let repo = tempdir().unwrap();
    // Keep git fact collection quiet so only diagnostic-level output appears on stderr.
    assert!(Command::new("git")
        .args(["init", "--quiet"])
        .current_dir(repo.path())
        .output()
        .unwrap()
        .status
        .success());
    fs::write(
        repo.path().join(".harriet.yaml"),
        r#"version: 1
extends: []
rules:
  - id: rw-missing-pattern
    when: { tool: Bash, arg_match: "warn-case" }
    then: { action: gate_rewrite, reason: "warn-case", rewrite_replace: "x" }
  - id: deny-dangerous
    when: { tool: Bash, arg_match: "rm -rf" }
    then: { action: gate_deny, reason: "blocked" }
"#,
    )
    .unwrap();

    let warn_payload =
        r#"{"session_id":"log-1","tool_name":"Bash","tool_input":{"command":"run warn-case"}}"#;
    let warn_expected =
        "harriet [warn]: gate_rewrite rule `rw-missing-pattern` has no rewrite_pattern";

    for (level, expect_warn) in [
        ("off", false),
        ("error", false),
        ("warn", true),
        ("info", true),
        ("debug", true),
        ("bogus", true), // invalid falls back to default `warn`
    ] {
        let out = run_harriet_with_env(
            home.path(),
            repo.path(),
            &["on", "--host", "codex", "PreToolUse"],
            Some(warn_payload),
            &[("HARRIET_LOG_LEVEL", level)],
        );
        assert!(out.status.success());
        assert_eq!(stdout_str(&out).trim(), "{}", "level={level}");
        let err = String::from_utf8_lossy(&out.stderr);
        if expect_warn {
            assert!(err.contains(warn_expected), "level={level} stderr={err}");
        } else {
            assert!(err.is_empty(), "level={level} unexpected stderr={err}");
        }
    }

    // Policy decisions are unaffected by log level; debug exposes git-fact degradation only.
    for (level, expect_debug) in [
        ("off", false),
        ("error", false),
        ("warn", false),
        ("debug", true),
    ] {
        let out = run_harriet_with_env(
            home.path(),
            repo.path(),
            &["on", "--host", "codex", "PreToolUse"],
            Some(
                r#"{"session_id":"log-1","tool_name":"Bash","tool_input":{"command":"rm -rf /tmp/x"}}"#,
            ),
            &[("HARRIET_LOG_LEVEL", level)],
        );
        assert!(out.status.success());
        let v: Value = serde_json::from_str(&stdout_str(&out)).unwrap();
        assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
        let err = String::from_utf8_lossy(&out.stderr);
        if expect_debug {
            assert!(
                err.contains("harriet [debug]:"),
                "level={level} stderr={err}"
            );
        } else {
            assert!(err.is_empty(), "level={level} unexpected stderr={err}");
        }
    }

    // Unknown HARRIET_MODE still fails open with `{}` and no stdout contamination.
    for (level, expect_error) in [("off", false), ("error", true)] {
        let out = run_harriet_with_env(
            home.path(),
            repo.path(),
            &["on", "--host", "codex", "PreToolUse"],
            Some(warn_payload),
            &[("HARRIET_LOG_LEVEL", level), ("HARRIET_MODE", "bogus")],
        );
        assert!(out.status.success());
        assert_eq!(stdout_str(&out).trim(), "{}", "level={level}");
        let err = String::from_utf8_lossy(&out.stderr);
        if expect_error {
            assert!(
                err.contains("Unknown HARRIET_MODE `bogus` (valid: enforce, observe)"),
                "level={level} stderr={err}"
            );
        } else {
            assert!(err.is_empty(), "level={level} unexpected stderr={err}");
        }
    }

    // Unknown host emits an error-level diagnostic while keeping stdout `{}`.
    let off_host = run_harriet_with_env(
        home.path(),
        repo.path(),
        &["on", "--host", "bogus", "PreToolUse"],
        Some(warn_payload),
        &[("HARRIET_LOG_LEVEL", "off")],
    );
    assert!(off_host.status.success());
    assert_eq!(stdout_str(&off_host).trim(), "{}");
    assert!(off_host.stderr.is_empty());
    let error_host = run_harriet_with_env(
        home.path(),
        repo.path(),
        &["on", "--host", "bogus", "PreToolUse"],
        Some(warn_payload),
        &[("HARRIET_LOG_LEVEL", "error")],
    );
    assert!(error_host.status.success());
    assert_eq!(stdout_str(&error_host).trim(), "{}");
    assert!(String::from_utf8_lossy(&error_host.stderr)
        .contains("harriet [error]: unknown host `bogus` (failing open)"));
}
