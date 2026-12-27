use crate::config::schema::{diagnose, HarrietConfig, LogLevel};
use crate::core::ledger::LedgerRecord;
use crate::core::test_commands::is_test_command;
use crate::core::triage::{triage_prompt, TurnFacts};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_GIT_TIMEOUT_MS: u64 = 1000;
const GIT_POLL_INTERVAL_MS: u64 = 10;
const MAX_REGEX_CACHE_ENTRIES: usize = 512;

thread_local! {
    static REGEX_CACHE: RefCell<HashMap<String, &'static Regex>> = RefCell::new(HashMap::new());
}

/// Return a cached compiled regex for `pattern`, or `None` if the pattern is invalid.
/// The cache is bounded per thread; invalid patterns are never cached.
pub(crate) fn cached_regex(pattern: &str) -> Option<&'static Regex> {
    REGEX_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(re) = cache.get(pattern) {
            return Some(*re);
        }
        if cache.len() >= MAX_REGEX_CACHE_ENTRIES {
            cache.clear();
        }
        let re: &'static Regex = Box::leak(Box::new(Regex::new(pattern).ok()?));
        cache.insert(pattern.to_string(), re);
        Some(re)
    })
}

#[cfg(test)]
pub(crate) fn regex_cache_len() -> usize {
    REGEX_CACHE.with(|cache| cache.borrow().len())
}

#[cfg(test)]
pub(crate) fn regex_cache_contains(pattern: &str) -> bool {
    REGEX_CACHE.with(|cache| cache.borrow().contains_key(pattern))
}

#[cfg(test)]
pub(crate) fn clear_regex_cache() {
    REGEX_CACHE.with(|cache| cache.borrow_mut().clear());
}

fn run_git_bounded(program: &str, argv: &[&str], timeout_ms: u64) -> Result<String, String> {
    let mut command = Command::new(program);
    command.args(argv);
    command.stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|e| format!("failed to spawn {}: {}", program, e))?;

    let limit = Duration::from_millis(timeout_ms);
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if start.elapsed() >= limit {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "{} timed out after {}ms; degrading to empty facts",
                        program, timeout_ms
                    ));
                }
                let remaining = limit.saturating_sub(start.elapsed());
                let step = Duration::from_millis(GIT_POLL_INTERVAL_MS)
                    .min(remaining)
                    .max(Duration::from_millis(1));
                std::thread::sleep(step);
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("failed waiting for {}: {}", program, e));
            }
        }
    }

    let mut stdout = String::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_string(&mut stdout);
    }
    match child.wait() {
        Ok(status) if status.success() => Ok(stdout),
        Ok(status) => Err(format!(
            "{} exited with status {}; degrading to empty facts",
            program, status
        )),
        Err(e) => Err(format!(
            "failed waiting for {}: {}; degrading to empty facts",
            program, e
        )),
    }
}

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
    cached_regex(&re).is_some_and(|r| r.is_match(p_norm))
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

fn git_touched_files_argv(program: &str, argv: &[&str], timeout_ms: u64) -> Vec<String> {
    match run_git_bounded(program, argv, timeout_ms) {
        Ok(out) => parse_porcelain_touched(&out),
        Err(diagnostic) => {
            diagnose!(LogLevel::Debug, "{}", diagnostic);
            Vec::new()
        }
    }
}

fn git_diff_lines_argv(program: &str, argv: &[&str], timeout_ms: u64) -> usize {
    match run_git_bounded(program, argv, timeout_ms) {
        Ok(out) => out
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
            .sum(),
        Err(diagnostic) => {
            diagnose!(LogLevel::Debug, "{}", diagnostic);
            0
        }
    }
}

pub fn git_touched_files_with_timeout(cwd: &Path, timeout_ms: u64) -> Vec<String> {
    let cwd_display = cwd.display().to_string();
    git_touched_files_argv(
        "git",
        &["-C", &cwd_display, "status", "--porcelain"],
        timeout_ms,
    )
}

pub fn git_diff_lines_with_timeout(cwd: &Path, timeout_ms: u64) -> usize {
    let cwd_display = cwd.display().to_string();
    git_diff_lines_argv(
        "git",
        &["-C", &cwd_display, "diff", "--numstat", "HEAD"],
        timeout_ms,
    )
}

pub fn git_touched_files(cwd: &Path) -> Vec<String> {
    git_touched_files_with_timeout(cwd, DEFAULT_GIT_TIMEOUT_MS)
}

pub fn git_diff_lines(cwd: &Path) -> usize {
    git_diff_lines_with_timeout(cwd, DEFAULT_GIT_TIMEOUT_MS)
}

fn collect_git_facts(cwd: &Path, git_timeout_ms: u64) -> (Vec<String>, usize) {
    if git_timeout_ms == DEFAULT_GIT_TIMEOUT_MS {
        (git_touched_files(cwd), git_diff_lines(cwd))
    } else {
        (
            git_touched_files_with_timeout(cwd, git_timeout_ms),
            git_diff_lines_with_timeout(cwd, git_timeout_ms),
        )
    }
}

fn cached_git_facts(cpath: &Path, ttl_ms: u64, ledger_len: usize) -> Option<(Vec<String>, usize)> {
    let raw = fs::read_to_string(cpath).ok()?;
    let cached = serde_json::from_str::<CachedGitFacts>(&raw).ok()?;
    if cached.ledger_len == ledger_len
        && now_ms().saturating_sub(cached.ts_ms) <= u128::from(ttl_ms)
    {
        Some((cached.touched_files, cached.diff_lines))
    } else {
        None
    }
}

fn load_or_collect_git_facts(
    cwd: &Path,
    cache_dir: Option<&Path>,
    ttl_ms: u64,
    ledger_len: usize,
    git_timeout_ms: u64,
) -> (Vec<String>, usize) {
    let Some(dir) = cache_dir else {
        return collect_git_facts(cwd, git_timeout_ms);
    };
    let cpath = cache_file_path(dir, cwd);
    // Check TTL and ledger length before spawning Git subprocesses.
    if let Some(cached) = cached_git_facts(&cpath, ttl_ms, ledger_len) {
        return cached;
    }
    let collected = collect_git_facts(cwd, git_timeout_ms);
    let entry = CachedGitFacts {
        ts_ms: now_ms(),
        ledger_len,
        touched_files: collected.0.clone(),
        diff_lines: collected.1,
    };
    if fs::create_dir_all(dir).is_ok() {
        if let Ok(encoded) = serde_json::to_string(&entry) {
            let _ = fs::write(&cpath, encoded);
        }
    }
    collected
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
        cfg.limits.git_timeout_ms,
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
        let (f1, d1) = load_or_collect_git_facts(tmp.path(), Some(&cache), 5000, 0, 1000);
        assert!(f1.is_empty());
        assert_eq!(d1, 0);
        assert!(cache_file_path(&cache, tmp.path()).exists());

        invalidate_facts_cache(&cache, tmp.path());
        assert!(!cache_file_path(&cache, tmp.path()).exists());
    }

    #[test]
    fn git_facts_cache_hit_skips_collection_and_miss_refreshes_entry() {
        let tmp = tempdir().unwrap();
        let cache = tmp.path().join("cache");
        fs::create_dir_all(&cache).unwrap();
        let cpath = cache_file_path(&cache, tmp.path());
        let sentinel = CachedGitFacts {
            ts_ms: now_ms(),
            ledger_len: 2,
            touched_files: vec!["src/cached.rs".to_string()],
            diff_lines: 42,
        };
        fs::write(&cpath, serde_json::to_string(&sentinel).unwrap()).unwrap();

        // Valid TTL + matching ledger_len returns cached facts without spawning Git.
        let (files, lines) = load_or_collect_git_facts(tmp.path(), Some(&cache), 5000, 2, 1000);
        assert_eq!(files, sentinel.touched_files);
        assert_eq!(lines, sentinel.diff_lines);

        // Ledger changed: collect fresh facts and refresh the cache entry.
        let (files, lines) = load_or_collect_git_facts(tmp.path(), Some(&cache), 5000, 3, 1000);
        assert!(files.is_empty());
        assert_eq!(lines, 0);
        let refreshed: CachedGitFacts =
            serde_json::from_str(&fs::read_to_string(&cpath).unwrap()).unwrap();
        assert_eq!(refreshed.ledger_len, 3);

        // Expired TTL: collect fresh facts again.
        let expired = CachedGitFacts {
            ts_ms: now_ms().saturating_sub(6000),
            ledger_len: 3,
            touched_files: vec!["src/stale.rs".to_string()],
            diff_lines: 99,
        };
        fs::write(&cpath, serde_json::to_string(&expired).unwrap()).unwrap();
        let (files, lines) = load_or_collect_git_facts(tmp.path(), Some(&cache), 5000, 3, 1000);
        assert!(files.is_empty());
        assert_eq!(lines, 0);
    }

    #[test]
    fn git_subprocess_timeout_degrades_to_empty_facts() {
        let start = Instant::now();
        let diagnostic = run_git_bounded("sh", &["-c", "sleep 30"], 20).unwrap_err();
        assert!(
            diagnostic.contains("timed out after 20ms"),
            "unexpected diagnostic: {}",
            diagnostic
        );
        assert!(start.elapsed() < Duration::from_secs(2));

        assert!(git_touched_files_argv("sh", &["-c", "sleep 30"], 20).is_empty());
        assert_eq!(git_diff_lines_argv("sh", &["-c", "sleep 30"], 20), 0);
        assert!(start.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn cached_regex_reuses_compiled_pattern_and_stays_bounded() {
        clear_regex_cache();
        let pat = r"^src/[a-z_]+\.rs$";
        let first = cached_regex(pat).unwrap();
        let second = cached_regex(pat).unwrap();
        assert!(std::ptr::eq(first, second), "expected cache hit");
        assert_eq!(regex_cache_len(), 1);
        assert!(regex_cache_contains(pat));

        // Invalid patterns are never cached.
        assert!(cached_regex("[").is_none());
        assert!(!regex_cache_contains("["));
        assert_eq!(regex_cache_len(), 1);

        assert!(match_glob("src/**", "src/main.rs"));
        assert_eq!(regex_cache_len(), 2);

        for i in 0..MAX_REGEX_CACHE_ENTRIES + 10 {
            cached_regex(&format!("^pattern-{}$", i));
        }
        assert!(regex_cache_len() <= MAX_REGEX_CACHE_ENTRIES);
    }
}
