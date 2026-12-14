use crate::config::schema::HarrietConfig;
use crate::core::ledger::LedgerRecord;
use crate::core::test_commands::is_test_command;
use crate::core::triage::{triage_prompt, TurnFacts};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn match_glob(pattern: &str, path: &str) -> bool {
    let p_norm = path.trim_start_matches("./");
    let pat_norm = pattern.trim_start_matches("./");
    let mut re = String::from("^");
    let chars: Vec<char> = pat_norm.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i + 2 < chars.len() && chars[i] == '*' && chars[i + 1] == '*' && chars[i + 2] == '/' {
            re.push_str("(?:.*/)?");
            i += 3;
        } else if i + 1 < chars.len() && chars[i] == '*' && chars[i + 1] == '*' {
            re.push_str(".*");
            i += 2;
        } else if chars[i] == '*' {
            re.push_str("[^/]*");
            i += 1;
        } else if chars[i] == '?' {
            re.push_str("[^/]");
            i += 1;
        } else {
            let ch = chars[i];
            if matches!(
                ch,
                '.' | '+' | '(' | ')' | '|' | '^' | '$' | '{' | '}' | '[' | ']' | '\\'
            ) {
                re.push('\\');
            }
            re.push(ch);
            i += 1;
        }
    }
    re.push('$');
    Regex::new(&re).is_ok_and(|r| r.is_match(p_norm))
}

pub fn matches_any_glob(patterns: &[String], path: &str) -> bool {
    patterns.iter().any(|p| match_glob(p, path))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedGitFacts {
    ts_ms: u128,
    ledger_len: usize,
    touched_files: Vec<String>,
    diff_lines: usize,
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn cache_file_path(cache_dir: &Path, cwd: &Path) -> PathBuf {
    let mut h = Sha256::new();
    h.update(cwd.display().to_string().as_bytes());
    let d = h.finalize();
    cache_dir.join(format!(
        "facts-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}.json",
        d[0], d[1], d[2], d[3], d[4], d[5]
    ))
}

pub fn invalidate_facts_cache(cache_dir: &Path, cwd: &Path) {
    let path = cache_file_path(cache_dir, cwd);
    let _ = fs::remove_file(path);
}

/// Parse `git status --porcelain` output into touched file paths.
/// For rename/copy entries (`R  old -> new`, `C  old -> new`) only the new
/// path is extracted. Quoted paths are unquoted.
fn parse_porcelain_touched(output: &str) -> Vec<String> {
    output
        .lines()
        .filter_map(|line| {
            if line.len() <= 3 {
                return None;
            }
            let raw = line[3..].trim();
            if raw.is_empty() {
                return None;
            }
            let path = match raw.find(" -> ") {
                Some(idx) => raw[idx + 4..].trim(),
                None => raw,
            };
            let path = path
                .strip_prefix('"')
                .and_then(|p| p.strip_suffix('"'))
                .unwrap_or(path);
            if path.is_empty() {
                None
            } else {
                Some(path.to_string())
            }
        })
        .collect()
}

pub fn git_touched_files(cwd: &Path) -> Vec<String> {
    let out = Command::new("git")
        .args(["-C", &cwd.display().to_string(), "status", "--porcelain"])
        .output();
    let Ok(o) = out else {
        return Vec::new();
    };
    if !o.status.success() {
        return Vec::new();
    }
    parse_porcelain_touched(&String::from_utf8_lossy(&o.stdout))
}

pub fn git_diff_lines(cwd: &Path) -> usize {
    let out = Command::new("git")
        .args([
            "-C",
            &cwd.display().to_string(),
            "diff",
            "--numstat",
            "HEAD",
        ])
        .output();
    let Ok(o) = out else {
        return 0;
    };
    if !o.status.success() {
        return 0;
    }
    String::from_utf8_lossy(&o.stdout)
        .lines()
        .map(|line| {
            let mut parts = line.split_whitespace();
            let add = parts
                .next()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            let del = parts
                .next()
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            add + del
        })
        .sum()
}

fn load_or_collect_git_facts(
    cwd: &Path,
    cache_dir: Option<&Path>,
    ttl_ms: u64,
    ledger_len: usize,
) -> (Vec<String>, usize) {
    if let Some(dir) = cache_dir {
        let cpath = cache_file_path(dir, cwd);
        if let Ok(raw) = fs::read_to_string(&cpath) {
            if let Ok(cached) = serde_json::from_str::<CachedGitFacts>(&raw) {
                if cached.ledger_len == ledger_len
                    && now_ms().saturating_sub(cached.ts_ms) <= u128::from(ttl_ms)
                {
                    return (cached.touched_files, cached.diff_lines);
                }
            }
        }
        let touched = git_touched_files(cwd);
        let diff_lines = git_diff_lines(cwd);
        let entry = CachedGitFacts {
            ts_ms: now_ms(),
            ledger_len,
            touched_files: touched.clone(),
            diff_lines,
        };
        if fs::create_dir_all(dir).is_ok() {
            if let Ok(encoded) = serde_json::to_string(&entry) {
                let _ = fs::write(&cpath, encoded);
            }
        }
        return (touched, diff_lines);
    }
    (git_touched_files(cwd), git_diff_lines(cwd))
}

#[allow(clippy::too_many_arguments)]
pub fn collect_facts(
    cwd: &Path,
    cfg: &HarrietConfig,
    event: &str,
    host: &str,
    session: &str,
    tool: Option<&str>,
    args: Option<&str>,
    prompt: &str,
    ledger_rows: &[LedgerRecord],
    cache_dir: Option<&Path>,
) -> TurnFacts {
    let (prompt_tokens, has_deictic, intent, completion_claim) =
        triage_prompt(prompt, &cfg.detection.locales);

    let (touched_files, diff_lines) = load_or_collect_git_facts(
        cwd,
        cache_dir,
        cfg.limits.facts_cache_ttl_ms,
        ledger_rows.len(),
    );

    let source_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.source, f));
    let tests_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.tests, f));
    let specs_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.specs, f));
    let changelog_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.changelog, f));

    let specs_present = cwd.join("docs").join("specs").is_dir();

    // Derive session streaks from ledger rows (reset on test success)
    let mut same_failure_count = 0usize;
    let mut last_sig: Option<&str> = None;
    let mut edits_since_test = 0usize;
    let mut verified_recently = false;

    for row in ledger_rows.iter().filter(|r| r.session == session) {
        if let Some(t) = &row.tool {
            if matches!(t.as_str(), "Edit" | "Write" | "MultiEdit") {
                edits_since_test += 1;
                verified_recently = false;
            }
        }
        if row.outcome.as_deref() == Some("test_pass") {
            edits_since_test = 0;
            same_failure_count = 0;
            last_sig = None;
            verified_recently = true;
        } else if row.outcome.as_deref() == Some("failure") {
            let sig = row.signature.as_deref().unwrap_or("");
            if Some(sig) == last_sig {
                same_failure_count += 1;
            } else {
                same_failure_count = 1;
                last_sig = row.signature.as_deref();
            }
        } else if row.outcome.as_deref() == Some("success") {
            same_failure_count = 0;
            last_sig = None;
        }
    }

    // If current command is itself a test command, don't nudge test-after-edits
    if tool == Some("Bash") {
        if let Some(cmd) = args {
            if is_test_command(cmd, &cfg.detection.test_commands) {
                edits_since_test = 0;
            }
        }
    }

    let substantive = diff_lines >= cfg.detection.substantive_diff_lines;

    TurnFacts {
        event: event.to_string(),
        host: host.to_string(),
        session: session.to_string(),
        tool: tool.map(str::to_string),
        args: args.map(str::to_string),
        prompt: prompt.to_string(),
        prompt_tokens,
        has_deictic,
        intent,
        completion_claim,
        verification_missing: source_touched && !verified_recently,
        same_failure_count,
        edits_since_test,
        source_touched,
        substantive,
        tests_untouched: source_touched && !tests_touched,
        specs_present,
        specs_untouched: specs_present && source_touched && !specs_touched,
        changelog_untouched: source_touched && !changelog_touched,
        touched_files,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn matches_nested_double_star_globs() {
        assert!(match_glob("src/**", "src/main.rs"));
        assert!(match_glob("packages/**/src/**", "packages/web/src/app.tsx"));
        assert!(match_glob("packages/**/src/**", "packages/src/index.ts"));
        assert!(match_glob("**/*.test.*", "src/core/policy.test.ts"));
        assert!(!match_glob("src/**", "README.md"));
        assert!(!match_glob(
            "packages/**/src/**",
            "packages/web/test/app.ts"
        ));
    }

    #[test]
    fn parses_renames_extracting_only_new_path() {
        let porcelain = "M  src/keep.rs\nR  src/old_name.rs -> src/new_name.rs\nAM src/added.rs\n?? untracked.txt\nR  \"spaced old.rs\" -> \"spaced new.rs\"\n";
        let files = parse_porcelain_touched(porcelain);
        assert_eq!(
            files,
            vec![
                "src/keep.rs",
                "src/new_name.rs",
                "src/added.rs",
                "untracked.txt",
                "spaced new.rs"
            ]
        );
        assert!(!files.iter().any(|f| f.contains("old_name")));
        assert!(!files.iter().any(|f| f.contains("->")));
    }

    #[test]
    fn caches_and_invalidates_git_facts() {
        let tmp = tempdir().unwrap();
        let cache = tmp.path().join("cache");
        let (f1, d1) = load_or_collect_git_facts(tmp.path(), Some(&cache), 5000, 0);
        assert!(f1.is_empty());
        assert_eq!(d1, 0);
        assert!(cache_file_path(&cache, tmp.path()).exists());

        invalidate_facts_cache(&cache, tmp.path());
        assert!(!cache_file_path(&cache, tmp.path()).exists());
    }
}
