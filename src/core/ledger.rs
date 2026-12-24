use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LedgerRecord {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub ts: String,
    pub host: String,
    pub session: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    pub band: String,
    pub action: String,
    pub bytes_injected: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default)]
    pub observed_only: bool,
}

pub fn now_iso_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("{}", secs)
}

pub fn ledger_file_path(base_dir: &Path) -> PathBuf {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let day = secs / 86_400;
    base_dir.join(format!("day-{}.jsonl", day))
}

pub fn append_row(path: &Path, record: &LedgerRecord) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let line = serde_json::to_string(record).map_err(|e| e.to_string())?;
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    writeln!(file, "{}", line).map_err(|e| e.to_string())
}

pub fn read_rows(path: &Path) -> Vec<LedgerRecord> {
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    raw.lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                None
            } else {
                serde_json::from_str::<LedgerRecord>(trimmed).ok()
            }
        })
        .collect()
}

pub fn read_all_rows(base_dir: &Path) -> Vec<LedgerRecord> {
    let Ok(entries) = fs::read_dir(base_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"))
        .collect();
    files.sort();
    let mut out = Vec::new();
    for f in files {
        out.extend(read_rows(&f));
    }
    out
}

/// Return at most `max_rows` newest ledger rows in chronological order,
/// scanning day shards from newest to oldest and stopping once the bound is hit.
pub fn read_recent_rows(base_dir: &Path, max_rows: usize) -> Vec<LedgerRecord> {
    if max_rows == 0 {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(base_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(u64, PathBuf)> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("jsonl"))
        .map(|p| {
            let day = p
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix("day-"))
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            (day, p)
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let mut recent: Vec<LedgerRecord> = Vec::new();
    for (_, path) in files {
        if recent.len() >= max_rows {
            break;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        for line in raw.lines().rev() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(record) = serde_json::from_str::<LedgerRecord>(trimmed) {
                recent.push(record);
                if recent.len() >= max_rows {
                    break;
                }
            }
        }
    }
    recent.reverse();
    recent
}

pub fn prune_ledger(base_dir: &Path, keep_days: u64) -> Result<usize, String> {
    let Ok(entries) = fs::read_dir(base_dir) else {
        return Ok(0);
    };
    let today = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() / 86_400)
        .unwrap_or(0);
    let cutoff = today.saturating_sub(keep_days);
    let mut removed = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(day_str) = stem.strip_prefix("day-") {
            if let Ok(day_num) = day_str.parse::<u64>() {
                if day_num < cutoff && fs::remove_file(&path).is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

#[derive(Debug, Clone, Default)]
pub struct LedgerSummary {
    pub total_events: usize,
    pub blocks: usize,
    pub nudges: usize,
    pub by_rule: BTreeMap<String, usize>,
    pub by_host: BTreeMap<String, usize>,
}

pub fn summarize_ledger(rows: &[LedgerRecord]) -> LedgerSummary {
    let mut sum = LedgerSummary {
        total_events: rows.len(),
        ..Default::default()
    };
    for r in rows {
        if r.band == "block" {
            sum.blocks += 1;
        } else if r.band == "nudge" {
            sum.nudges += 1;
        }
        if let Some(id) = &r.rule_id {
            *sum.by_rule.entry(id.clone()).or_insert(0) += 1;
        }
        *sum.by_host.entry(r.host.clone()).or_insert(0) += 1;
    }
    sum
}

pub fn compile_open_state(rows: &[LedgerRecord], session: &str, max_chars: usize) -> String {
    let mut lines = Vec::new();
    for r in rows.iter().rev() {
        if r.session != session {
            continue;
        }
        if r.band == "block" || r.band == "nudge" {
            lines.push(format!(
                "- [{}] {} ({})",
                r.band,
                r.rule_id.as_deref().unwrap_or("policy"),
                r.action
            ));
        }
        if lines.len() >= 10 {
            break;
        }
    }
    lines.reverse();
    let joined = lines.join("\n");
    joined.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn appends_reads_and_summarizes_ledger_rows() {
        let tmp = tempdir().unwrap();
        let path = ledger_file_path(tmp.path());
        append_row(
            &path,
            &LedgerRecord {
                schema_version: default_schema_version(),
                ts: "1".into(),
                host: "codex".into(),
                session: "s1".into(),
                event: "PreToolUse".into(),
                rule_id: Some("deny-force-push".into()),
                band: "block".into(),
                action: "gate_deny".into(),
                bytes_injected: 0,
                outcome: Some("block".into()),
                signature: None,
                tool: Some("Bash".into()),
                observed_only: false,
            },
        )
        .unwrap();

        let rows = read_all_rows(tmp.path());
        assert_eq!(rows.len(), 1);
        let summary = summarize_ledger(&rows);
        assert_eq!(summary.blocks, 1);
        assert_eq!(summary.by_rule.get("deny-force-push"), Some(&1));
        assert!(compile_open_state(&rows, "s1", 500).contains("deny-force-push"));
    }

    fn make_record(ts: &str) -> LedgerRecord {
        LedgerRecord {
            schema_version: default_schema_version(),
            ts: ts.into(),
            host: "codex".into(),
            session: "s1".into(),
            event: "PostToolUse".into(),
            rule_id: None,
            band: "pass".into(),
            action: "post_tool".into(),
            bytes_injected: 0,
            outcome: None,
            signature: None,
            tool: None,
            observed_only: false,
        }
    }

    #[test]
    fn read_recent_rows_bounds_and_orders_chronologically_across_shards() {
        let tmp = tempdir().unwrap();
        for (day, stamps) in [
            ("day-1", vec!["1", "2", "3"]),
            ("day-2", vec!["4", "5", "6"]),
            ("day-3", vec!["7", "8"]),
        ] {
            let path = tmp.path().join(format!("{}.jsonl", day));
            for ts in stamps {
                append_row(&path, &make_record(ts)).unwrap();
            }
        }

        let recent = read_recent_rows(tmp.path(), 4);
        assert_eq!(
            recent.iter().map(|r| r.ts.as_str()).collect::<Vec<_>>(),
            vec!["5", "6", "7", "8"]
        );
        assert_eq!(
            read_recent_rows(tmp.path(), 100)
                .iter()
                .map(|r| r.ts.as_str())
                .collect::<Vec<_>>(),
            vec!["1", "2", "3", "4", "5", "6", "7", "8"]
        );
        assert!(read_recent_rows(tmp.path(), 0).is_empty());
    }

    #[test]
    fn old_rows_deserialize_with_default_schema_version_and_observed_only() {
        let legacy = r#"{"ts":"1","host":"codex","session":"s1","event":"PreToolUse","band":"block","action":"gate_deny","bytes_injected":0}"#;
        let row: LedgerRecord = serde_json::from_str(legacy).unwrap();
        assert_eq!(row.schema_version, 1);
        assert!(!row.observed_only);
        assert_eq!(row.band, "block");

        let observed = LedgerRecord {
            observed_only: true,
            ..make_record("2")
        };
        let line = serde_json::to_string(&observed).unwrap();
        assert!(line.contains("\"schema_version\":1"));
        assert!(line.contains("\"observed_only\":true"));
        let parsed: LedgerRecord = serde_json::from_str(&line).unwrap();
        assert_eq!(parsed, observed);
    }
}
