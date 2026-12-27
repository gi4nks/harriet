use crate::config::schema::{diagnose, HarrietConfig, LogLevel};
use crate::core::ledger::LedgerRecord;
use crate::core::test_commands::is_test_command;
use crate::core::triage::{triage_prompt, TurnFacts};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DEFAULT_GIT_TIMEOUT_MS: u64 = 1000;
const GIT_POLL_INTERVAL_MS: u64 = 10;
const MAX_REGEX_CACHE_ENTRIES: usize = 512;

struct RegexCache {
    entries: HashMap<String, Arc<Regex>>,
    /// Keys in least- to most-recently-used order.
    order: VecDeque<String>,
}

impl RegexCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn get(&mut self, pattern: &str) -> Option<Arc<Regex>> {
        let re = Arc::clone(self.entries.get(pattern)?);
        self.touch(pattern);
        Some(re)
    }

    fn touch(&mut self, pattern: &str) {
        if self.entries.contains_key(pattern) {
            self.order.retain(|key| key != pattern);
            self.order.push_back(pattern.to_string());
        }
    }

    fn insert(&mut self, pattern: String, re: Arc<Regex>) {
        if self.entries.contains_key(&pattern) {
            self.touch(&pattern);
            return;
        }
        if self.entries.len() >= MAX_REGEX_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(pattern.clone(), re);
        self.order.push_back(pattern);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    fn contains_key(&self, pattern: &str) -> bool {
        self.entries.contains_key(pattern)
    }

    #[cfg(test)]
    fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }
}

thread_local! {
    static REGEX_CACHE: RefCell<RegexCache> = RefCell::new(RegexCache::new());
}

/// Return a cached compiled regex for `pattern`, or `None` if the pattern is invalid.
/// The cache is bounded per thread with LRU eviction; invalid patterns are never cached.
pub(crate) fn cached_regex(pattern: &str) -> Option<Arc<Regex>> {
    REGEX_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(re) = cache.get(pattern) {
            return Some(re);
        }
        let re = Arc::new(Regex::new(pattern).ok()?);
        cache.insert(pattern.to_string(), Arc::clone(&re));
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

    // Stream stdout chunks on a separate thread so an inherited pipe held open
    // by a grandchild cannot stall `read_to_end` past the deadline.
    let (tx, rx) = channel();
    if let Some(mut pipe) = child.stdout.take() {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        bytes.extend_from_slice(&buf[..n]);
                        let _ = tx.send(String::from_utf8_lossy(&bytes).into_owned());
                    }
                }
            }
        });
    } else {
        let _ = tx.send(String::new());
    }

    let limit = Duration::from_millis(timeout_ms);
    let start = Instant::now();
    let mut status = None;
    let mut stdout = None;
    loop {
        let remaining = limit.saturating_sub(start.elapsed());
        if status.is_none() {
            match child.try_wait() {
                Ok(Some(s)) => status = Some(s),
                Ok(None) => {}
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("failed waiting for {}: {}", program, e));
                }
            }
        }
        if stdout.is_none() {
            let step = remaining
                .min(Duration::from_millis(GIT_POLL_INTERVAL_MS))
                .max(Duration::from_millis(1));
            match rx.recv_timeout(step) {
                Ok(out) => {
                    // Drain newer snapshots so partial output is not returned.
                    let mut latest = out;
                    while let Ok(newer) = rx.try_recv() {
                        latest = newer;
                    }
                    stdout = Some(latest);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => stdout = Some(String::new()),
            }
        }
        if status.is_some() && stdout.is_some() {
            break;
        }
        if start.elapsed() >= limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "{} timed out after {}ms; degrading to empty facts",
                program, timeout_ms
            ));
        }
    }

    let (status, stdout) = match (status, stdout) {
        (Some(status), Some(stdout)) => (status, stdout),
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "{} timed out after {}ms; degrading to empty facts",
                program, timeout_ms
            ));
        }
    };
    if status.success() {
        Ok(stdout)
    } else {
        Err(format!(
            "{} exited with status {}; degrading to empty facts",
            program, status
        ))
    }
}

/// Normalize a path or glob for matching: convert `\` to `/`, strip an exact
/// `cwd` prefix, drop leading `./` segments, and collapse duplicate slashes.
/// Absolute paths outside `cwd` retain their leading `/` so a relative pattern
/// cannot match them.
pub fn normalize_glob_input(input: &str, cwd: &Path) -> String {
    let slash = input.replace('\\', "/");
    let cwd_slash = cwd.display().to_string().replace('\\', "/");
    let cwd_prefix = cwd_slash.trim_end_matches('/');
    let without_cwd = if cwd_prefix.is_empty() {
        slash.as_str()
    } else {
        slash
            .strip_prefix(cwd_prefix)
            .and_then(|rest| rest.strip_prefix('/'))
            .unwrap_or(slash.as_str())
    };
    let mut out = String::with_capacity(without_cwd.len());
    let mut prev_slash = false;
    for ch in without_cwd.trim_start_matches("./").chars() {
        if ch == '/' && prev_slash {
            continue;
        }
        out.push(ch);
        prev_slash = ch == '/';
    }
    out
}

pub fn match_glob(pattern: &str, path: &str, cwd: &Path) -> bool {
    let p_norm = normalize_glob_input(path, cwd);
    let pat_norm = normalize_glob_input(pattern, cwd);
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
    cached_regex(&re).is_some_and(|r| r.is_match(&p_norm))
}

pub fn matches_any_glob(patterns: &[String], path: &str, cwd: &Path) -> bool {
    patterns.iter().any(|p| match_glob(p, path, cwd))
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

/// Parse `git status --porcelain` output into (touched, untracked) file paths.
/// For rename/copy entries (`R  old -> new`, `C  old -> new`) only the new
/// path is extracted. Quoted paths are unquoted.
fn parse_porcelain(output: &str) -> (Vec<String>, Vec<String>) {
    let mut touched = Vec::new();
    let mut untracked = Vec::new();
    for line in output.lines() {
        if line.len() <= 3 {
            continue;
        }
        let status = &line.as_bytes()[..2];
        let raw = line[3..].trim();
        if raw.is_empty() {
            continue;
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
            continue;
        }
        if status.contains(&b'?') {
            untracked.push(path.to_string());
        }
        touched.push(path.to_string());
    }
    (touched, untracked)
}

#[cfg(test)]
fn parse_porcelain_touched(output: &str) -> Vec<String> {
    parse_porcelain(output).0
}

fn git_status_facts(cwd: &Path, timeout_ms: u64) -> (Vec<String>, Vec<String>) {
    let cwd_display = cwd.display().to_string();
    let argv = ["-C", cwd_display.as_str(), "status", "--porcelain", "-uall"];
    match run_git_bounded("git", &argv, timeout_ms) {
        Ok(out) => parse_porcelain(&out),
        Err(diagnostic) => {
            diagnose!(LogLevel::Debug, "{}", diagnostic);
            (Vec::new(), Vec::new())
        }
    }
}

fn sum_numstat(output: &str) -> usize {
    output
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

fn git_diff_lines_argv(program: &str, argv: &[&str], timeout_ms: u64) -> usize {
    match run_git_bounded(program, argv, timeout_ms) {
        Ok(out) => sum_numstat(&out),
        Err(diagnostic) => {
            diagnose!(LogLevel::Debug, "{}", diagnostic);
            0
        }
    }
}

fn head_is_unborn(cwd: &Path) -> bool {
    let Ok(head) = fs::read_to_string(cwd.join(".git").join("HEAD")) else {
        return false;
    };
    let Some(target) = head.trim().strip_prefix("ref: ") else {
        return false;
    };
    !cwd.join(".git").join(target).exists()
}

const MAX_UNTRACKED_SCAN_BYTES: u64 = 256 * 1024;

fn untracked_file_lines(cwd: &Path, path: &str) -> usize {
    let rel = Path::new(path);
    if rel.is_absolute() {
        return 0;
    }
    let Ok(file) = fs::File::open(cwd.join(rel)) else {
        return 0;
    };
    let mut bytes = Vec::new();
    if file
        .take(MAX_UNTRACKED_SCAN_BYTES)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return 0;
    }
    if bytes.is_empty() || bytes.contains(&0) {
        return 0;
    }
    let newlines = bytes.iter().filter(|&&b| b == b'\n').count();
    newlines + usize::from(bytes.last() != Some(&b'\n'))
}

#[allow(dead_code)]
pub fn git_touched_files_with_timeout(cwd: &Path, timeout_ms: u64) -> Vec<String> {
    git_status_facts(cwd, timeout_ms).0
}

pub fn git_diff_lines_with_timeout(cwd: &Path, timeout_ms: u64) -> usize {
    let cwd_display = cwd.display().to_string();
    let head_argv = ["-C", cwd_display.as_str(), "diff", "--numstat", "HEAD"];
    match run_git_bounded("git", &head_argv, timeout_ms) {
        Ok(out) => sum_numstat(&out),
        Err(diagnostic) => {
            diagnose!(LogLevel::Debug, "{}", diagnostic);
            if head_is_unborn(cwd) {
                // No commits yet: combine staged (empty tree -> index),
                // unstaged (index -> worktree) and untracked line counts.
                let cached_argv = ["-C", cwd_display.as_str(), "diff", "--cached", "--numstat"];
                let worktree_argv = ["-C", cwd_display.as_str(), "diff", "--numstat"];
                let (_, untracked) = git_status_facts(cwd, timeout_ms);
                git_diff_lines_argv("git", &cached_argv, timeout_ms)
                    + git_diff_lines_argv("git", &worktree_argv, timeout_ms)
                    + untracked
                        .iter()
                        .map(|path| untracked_file_lines(cwd, path))
                        .sum::<usize>()
            } else {
                0
            }
        }
    }
}

#[allow(dead_code)]
pub fn git_touched_files(cwd: &Path) -> Vec<String> {
    git_touched_files_with_timeout(cwd, DEFAULT_GIT_TIMEOUT_MS)
}

pub fn git_diff_lines(cwd: &Path) -> usize {
    git_diff_lines_with_timeout(cwd, DEFAULT_GIT_TIMEOUT_MS)
}

fn collect_git_facts(cwd: &Path, git_timeout_ms: u64) -> (Vec<String>, usize) {
    let (touched, untracked) = git_status_facts(cwd, git_timeout_ms);
    let mut diff_lines = if git_timeout_ms == DEFAULT_GIT_TIMEOUT_MS {
        git_diff_lines(cwd)
    } else {
        git_diff_lines_with_timeout(cwd, git_timeout_ms)
    };
    // `--numstat` omits untracked paths; count their lines directly, except on
    // an unborn HEAD where `git_diff_lines_with_timeout` already includes them.
    if !head_is_unborn(cwd) {
        diff_lines += untracked
            .iter()
            .map(|path| untracked_file_lines(cwd, path))
            .sum::<usize>();
    }
    (touched, diff_lines)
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
        .any(|f| matches_any_glob(&cfg.paths.source, f, cwd));
    let tests_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.tests, f, cwd));
    let specs_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.specs, f, cwd));
    let changelog_touched = touched_files
        .iter()
        .any(|f| matches_any_glob(&cfg.paths.changelog, f, cwd));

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
        let cwd = Path::new("");
        assert!(match_glob("src/**", "src/main.rs", cwd));
        assert!(match_glob(
            "packages/**/src/**",
            "packages/web/src/app.tsx",
            cwd
        ));
        assert!(match_glob(
            "packages/**/src/**",
            "packages/src/index.ts",
            cwd
        ));
        assert!(match_glob("**/*.test.*", "src/core/policy.test.ts", cwd));
        assert!(!match_glob("src/**", "README.md", cwd));
        assert!(!match_glob(
            "packages/**/src/**",
            "packages/web/test/app.ts",
            cwd
        ));
    }

    #[test]
    fn normalizes_cwd_prefixes_and_backslashes_before_glob_matching() {
        let cwd = Path::new("/work/proj");
        let patterns = vec!["src/**".to_string()];
        assert!(matches_any_glob(&patterns, "/work/proj/src/main.rs", cwd));
        assert!(matches_any_glob(
            &patterns,
            r"C:\work\proj\src\main.rs",
            Path::new(r"C:\work\proj")
        ));
        assert!(matches_any_glob(
            &["/work/proj/src/**".to_string()],
            "src/main.rs",
            cwd
        ));
        assert!(match_glob(
            r"/work/proj/migrations\**.sql",
            "/work/proj/migrations/001.sql",
            cwd
        ));
        assert!(!matches_any_glob(&patterns, "/other/proj/src/main.rs", cwd));
        assert!(!matches_any_glob(&patterns, "/work/proj/README.md", cwd));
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

        assert_eq!(git_diff_lines_argv("sh", &["-c", "sleep 30"], 20), 0);
        assert!(start.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn cached_regex_reuses_compiled_pattern_and_stays_bounded() {
        clear_regex_cache();
        let pat = r"^src/[a-z_]+\.rs$";
        let first = cached_regex(pat).unwrap();
        let second = cached_regex(pat).unwrap();
        assert!(
            std::sync::Arc::ptr_eq(&first, &second),
            "expected cache hit"
        );
        assert_eq!(regex_cache_len(), 1);
        assert!(regex_cache_contains(pat));

        // Invalid patterns are never cached.
        assert!(cached_regex("[").is_none());
        assert!(!regex_cache_contains("["));
        assert_eq!(regex_cache_len(), 1);

        assert!(match_glob("src/**", "src/main.rs", Path::new("")));
        assert_eq!(regex_cache_len(), 2);

        for i in 0..MAX_REGEX_CACHE_ENTRIES + 10 {
            cached_regex(&format!("^pattern-{}$", i));
        }
        assert_eq!(regex_cache_len(), MAX_REGEX_CACHE_ENTRIES);
    }

    #[test]
    fn cached_regex_lru_evicts_oldest_only_without_wholesale_clear() {
        clear_regex_cache();
        let hot = "^hot-[0-9]+$".to_string();
        assert!(cached_regex(&hot).is_some());
        for i in 0..MAX_REGEX_CACHE_ENTRIES - 1 {
            assert!(cached_regex(&format!("^fill-{}$", i)).is_some());
        }
        assert_eq!(regex_cache_len(), MAX_REGEX_CACHE_ENTRIES);

        // Refresh `hot` so the oldest untouched entry becomes the eviction victim.
        assert!(cached_regex(&hot).is_some());
        assert!(cached_regex("^new-pattern$").is_some());

        assert_eq!(regex_cache_len(), MAX_REGEX_CACHE_ENTRIES);
        assert!(regex_cache_contains(&hot));
        assert!(
            !regex_cache_contains("^fill-0$"),
            "least-recently-used entry should be evicted"
        );
        assert!(
            regex_cache_contains("^fill-1$"),
            "eviction must not clear all hot patterns"
        );
        assert!(regex_cache_contains("^new-pattern$"));
        clear_regex_cache();
        assert_eq!(regex_cache_len(), 0);
    }

    #[test]
    fn git_stdout_read_does_not_block_on_inherited_pipe() {
        let start = Instant::now();
        // The grandchild inherits stdout and keeps the pipe open after the
        // direct child exits; the hook must not wait for EOF.
        let out = run_git_bounded("sh", &["-c", "echo ok; sleep 30 & exit 0"], 50).unwrap();
        assert_eq!(out.trim(), "ok");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn untracked_files_and_unborn_head_contribute_diff_lines() {
        let tmp = tempdir().unwrap();
        let status = Command::new("git")
            .args(["init", "-q"])
            .current_dir(tmp.path())
            .status()
            .unwrap();
        assert!(status.success());

        let content: String = (1..=25).map(|i| format!("line {}\n", i)).collect();
        fs::create_dir_all(tmp.path().join("src")).unwrap();
        fs::write(tmp.path().join("src/new.rs"), &content).unwrap();

        let touched = git_touched_files(tmp.path());
        assert_eq!(touched, vec!["src/new.rs".to_string()]);
        assert_eq!(git_diff_lines(tmp.path()), 25);

        let (facts_touched, facts_diff) = collect_git_facts(tmp.path(), DEFAULT_GIT_TIMEOUT_MS);
        assert_eq!(facts_touched, touched);
        assert_eq!(facts_diff, 25);
        let facts = collect_facts(
            tmp.path(),
            &HarrietConfig::default(),
            "PreToolUse",
            "opencode",
            "s1",
            None,
            None,
            "",
            &[],
            None,
        );
        assert!(facts.source_touched);
        assert!(facts.substantive);

        // Staged additions on an unborn HEAD are also counted.
        let add = Command::new("git")
            .args(["add", "src/new.rs"])
            .current_dir(tmp.path())
            .status()
            .unwrap();
        assert!(add.success());
        assert_eq!(git_diff_lines(tmp.path()), 25);
    }
}
