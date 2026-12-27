use crate::config::paths::{
    resolve_global_config_candidates, resolve_project_config_candidates, shadowed_config_candidates,
};
use crate::config::presets::{resolve_preset_rules, DEFAULT_PRESETS};
use crate::core::policy::Rule;
use crate::core::test_commands::DEFAULT_TEST_COMMAND_PATTERNS;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Minimum severity emitted on stderr by [`diagnostic`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Off,
    Error,
    Warn,
    Info,
    Debug,
}

impl LogLevel {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "off" => Some(Self::Off),
            "error" => Some(Self::Error),
            "warn" => Some(Self::Warn),
            "info" => Some(Self::Info),
            "debug" => Some(Self::Debug),
            _ => None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }
}

fn level_enabled(level: LogLevel, env_raw: Option<&str>) -> bool {
    let configured = env_raw.and_then(LogLevel::parse).unwrap_or(LogLevel::Warn);
    level != LogLevel::Off && level <= configured
}

/// Cached once per process so hooks (~2–4 ms) never re-read the environment.
pub fn log_enabled(level: LogLevel) -> bool {
    static ENV: OnceLock<Option<String>> = OnceLock::new();
    let env = ENV.get_or_init(|| std::env::var("HARRIET_LOG_LEVEL").ok());
    level_enabled(level, env.as_deref())
}

/// Single stderr-only diagnostic sink; never writes to stdout or fails closed.
pub fn diagnostic(level: LogLevel, args: std::fmt::Arguments<'_>) {
    if log_enabled(level) {
        eprintln!("harriet [{}]: {}", level.label(), args);
    }
}

macro_rules! diagnose {
    ($level:expr, $($arg:tt)*) => {
        $crate::config::schema::diagnostic($level, format_args!($($arg)*))
    };
}
pub(crate) use diagnose;

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HarrietMode {
    #[default]
    Enforce,
    Observe,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct HarrietPathsConfig {
    pub source: Vec<String>,
    pub tests: Vec<String>,
    pub specs: Vec<String>,
    pub changelog: Vec<String>,
}

impl Default for HarrietPathsConfig {
    fn default() -> Self {
        Self {
            source: vec!["src/**".into(), "packages/**/src/**".into()],
            tests: vec![
                "test/**".into(),
                "tests/**".into(),
                "**/*.test.*".into(),
                "**/*.spec.*".into(),
            ],
            specs: vec!["docs/specs/**".into()],
            changelog: vec!["CHANGELOG.md".into(), "docs/changelog/**".into()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct HarrietDetectionConfig {
    pub locales: Vec<String>,
    pub substantive_diff_lines: usize,
    pub test_commands: Vec<String>,
}

impl Default for HarrietDetectionConfig {
    fn default() -> Self {
        Self {
            locales: vec!["en".into()],
            substantive_diff_lines: 20,
            test_commands: DEFAULT_TEST_COMMAND_PATTERNS
                .iter()
                .map(|s| s.to_string())
                .collect(),
        }
    }
}

/// Default cap on ledger rows scanned in a single pass.
pub const DEFAULT_LEDGER_SCAN_MAX_ROWS: usize = 5000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct HarrietLimitsConfig {
    pub max_continuations: usize,
    pub open_state_max_chars: usize,
    pub nudge_budget_bytes: usize,
    pub git_timeout_ms: u64,
    pub facts_cache_ttl_ms: u64,
    pub ledger_scan_max_rows: usize,
    pub auto_prune_days: u64,
}

impl Default for HarrietLimitsConfig {
    fn default() -> Self {
        Self {
            max_continuations: 1,
            open_state_max_chars: 2500,
            nudge_budget_bytes: 500,
            git_timeout_ms: 1000,
            facts_cache_ttl_ms: 3000,
            ledger_scan_max_rows: DEFAULT_LEDGER_SCAN_MAX_ROWS,
            auto_prune_days: 0,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct HarrietStorageConfig {
    pub state_dir: Option<String>,
    pub cache_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, deny_unknown_fields)]
pub struct HarrietConfig {
    pub version: u32,
    pub mode: HarrietMode,
    pub extends: Vec<String>,
    pub paths: HarrietPathsConfig,
    pub detection: HarrietDetectionConfig,
    pub limits: HarrietLimitsConfig,
    pub storage: HarrietStorageConfig,
    pub rules: Vec<Rule>,
}

impl Default for HarrietConfig {
    fn default() -> Self {
        Self {
            version: 1,
            mode: HarrietMode::Enforce,
            extends: DEFAULT_PRESETS.iter().map(|s| s.to_string()).collect(),
            paths: HarrietPathsConfig::default(),
            detection: HarrietDetectionConfig::default(),
            limits: HarrietLimitsConfig::default(),
            storage: HarrietStorageConfig::default(),
            rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct LoadedConfig {
    pub config: HarrietConfig,
    pub effective_rules: Vec<Rule>,
    pub sources: Vec<PathBuf>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct PartialHarrietConfig {
    version: Option<u32>,
    mode: Option<HarrietMode>,
    extends: Option<Vec<String>>,
    paths: Option<HarrietPathsConfig>,
    detection: Option<HarrietDetectionConfig>,
    limits: Option<HarrietLimitsConfig>,
    storage: Option<HarrietStorageConfig>,
    rules: Option<Vec<Rule>>,
}

fn parse_partial_config_str(raw: &str, is_json: bool) -> Result<PartialHarrietConfig, String> {
    if raw.trim().is_empty() {
        return Ok(PartialHarrietConfig::default());
    }
    if is_json {
        serde_json::from_str::<PartialHarrietConfig>(raw)
            .map_err(|e| format!("Invalid JSON config: {}", e))
    } else {
        serde_yaml::from_str::<PartialHarrietConfig>(raw)
            .map_err(|e| format!("Invalid YAML config: {}", e))
    }
}

pub fn merge_rules(base: Vec<Rule>, overlay: Vec<Rule>) -> Vec<Rule> {
    let mut map: HashMap<String, usize> = HashMap::new();
    let mut out = Vec::new();
    for r in base.into_iter().chain(overlay) {
        if let Some(&idx) = map.get(&r.id) {
            out[idx] = r;
        } else {
            map.insert(r.id.clone(), out.len());
            out.push(r);
        }
    }
    out
}

fn parse_mode_env(mode_env: Option<&str>) -> Result<Option<HarrietMode>, String> {
    let Some(raw) = mode_env else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    match trimmed.to_ascii_lowercase().as_str() {
        "observe" => Ok(Some(HarrietMode::Observe)),
        "enforce" => Ok(None),
        _ => Err(format!(
            "Unknown HARRIET_MODE `{}` (valid: enforce, observe)",
            trimmed
        )),
    }
}

pub fn load_effective_config(cwd: &Path, home: &Path) -> Result<LoadedConfig, String> {
    load_effective_config_with_mode_env(cwd, home, std::env::var("HARRIET_MODE").ok().as_deref())
}

fn load_effective_config_with_mode_env(
    cwd: &Path,
    home: &Path,
    mode_env: Option<&str>,
) -> Result<LoadedConfig, String> {
    let env_observe = parse_mode_env(mode_env)?;
    let mut cfg = HarrietConfig::default();
    let mut sources = Vec::new();
    let mut warnings = Vec::new();

    if let Some(mode) = env_observe {
        cfg.mode = mode;
    }

    // Load first existing global config, then first existing project config.
    cfg = load_first_existing_config(
        &resolve_global_config_candidates(home),
        cfg,
        &mut sources,
        &mut warnings,
    )?;
    cfg = load_first_existing_config(
        &resolve_project_config_candidates(cwd),
        cfg,
        &mut sources,
        &mut warnings,
    )?;

    // Re-apply HARRIET_MODE=observe override at highest precedence
    if let Some(mode) = env_observe {
        cfg.mode = mode;
    }

    let preset_rules = resolve_preset_rules(&cfg.extends)?;
    let effective_rules = merge_rules(preset_rules, cfg.rules.clone())
        .into_iter()
        .filter(|r| r.enabled)
        .collect();

    Ok(LoadedConfig {
        config: cfg,
        effective_rules,
        sources,
        warnings,
    })
}

fn load_first_existing_config(
    candidates: &[PathBuf],
    cfg: HarrietConfig,
    sources: &mut Vec<PathBuf>,
    warnings: &mut Vec<String>,
) -> Result<HarrietConfig, String> {
    let Some(selected) = candidates.iter().find(|c| c.is_file()) else {
        return Ok(cfg);
    };
    let raw = fs::read_to_string(selected)
        .map_err(|e| format!("Failed reading {}: {}", selected.display(), e))?;
    let is_json = selected.extension().and_then(|e| e.to_str()) == Some("json");
    let parsed = parse_partial_config_str(&raw, is_json)?;
    let cfg = apply_partial_config(cfg, parsed);
    sources.push(selected.clone());
    for shadowed in shadowed_config_candidates(candidates, selected) {
        let warning = format!(
            "Shadowed config ignored: {} (using {})",
            shadowed.display(),
            selected.display()
        );
        diagnose!(LogLevel::Warn, "{}", warning);
        warnings.push(warning);
    }
    Ok(cfg)
}

fn apply_partial_config(base: HarrietConfig, overlay: PartialHarrietConfig) -> HarrietConfig {
    let merged_rules = match overlay.rules {
        Some(rules) => merge_rules(base.rules, rules),
        None => base.rules,
    };
    let storage = match overlay.storage {
        Some(s) => HarrietStorageConfig {
            state_dir: s.state_dir.or(base.storage.state_dir),
            cache_dir: s.cache_dir.or(base.storage.cache_dir),
        },
        None => base.storage,
    };
    HarrietConfig {
        version: overlay.version.unwrap_or(base.version),
        mode: overlay.mode.unwrap_or(base.mode),
        extends: overlay.extends.unwrap_or(base.extends),
        paths: overlay.paths.unwrap_or(base.paths),
        detection: overlay.detection.unwrap_or(base.detection),
        limits: overlay.limits.unwrap_or(base.limits),
        storage,
        rules: merged_rules,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn parses_yaml_and_overrides_preset_rules_by_id() {
        let tmp = tempdir().unwrap();
        let yaml = r#"
version: 1
mode: observe
extends:
  - safety
rules:
  - id: deny-force-push
    enabled: false
    when:
      tool: Bash
    then:
      action: log_only
"#;
        fs::write(tmp.path().join(".harriet.yaml"), yaml).unwrap();
        let loaded = load_effective_config(tmp.path(), tmp.path()).unwrap();
        assert_eq!(loaded.config.mode, HarrietMode::Observe);
        assert!(loaded
            .effective_rules
            .iter()
            .all(|r| r.id != "deny-force-push"));
        assert!(loaded
            .effective_rules
            .iter()
            .any(|r| r.id == "deny-destructive-shell"));
    }

    #[test]
    fn explicit_empty_extends_clears_default_presets() {
        let tmp = tempdir().unwrap();
        fs::write(
            tmp.path().join(".harriet.yaml"),
            "version: 1\nextends: []\n",
        )
        .unwrap();
        let loaded = load_effective_config(tmp.path(), tmp.path()).unwrap();
        assert!(loaded.config.extends.is_empty());
        assert!(loaded.effective_rules.is_empty());
    }

    #[test]
    fn limits_defaults_and_rejects_removed_keys() {
        assert_eq!(
            HarrietLimitsConfig::default(),
            HarrietLimitsConfig {
                max_continuations: 1,
                open_state_max_chars: 2500,
                nudge_budget_bytes: 500,
                git_timeout_ms: 1000,
                facts_cache_ttl_ms: 3000,
                ledger_scan_max_rows: 5000,
                auto_prune_days: 0,
            }
        );

        for removed in [
            "clarifyDeicticTokens",
            "featureReportMaxChars",
            "patchLines",
            "sameFailureLimit",
        ] {
            let raw = format!("version: 1\nlimits:\n  {}: 1\n", removed);
            let err = parse_partial_config_str(&raw, false).unwrap_err();
            assert!(
                err.contains("unknown field") && err.contains(removed),
                "expected unknown field error for {}, got: {}",
                removed,
                err
            );
        }
    }

    #[test]
    fn rejects_unknown_harriet_mode_with_diagnostic() {
        let tmp = tempdir().unwrap();
        let err =
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), Some("bogus")).unwrap_err();
        assert!(
            err.contains("Unknown HARRIET_MODE `bogus` (valid: enforce, observe)"),
            "unexpected error: {}",
            err
        );
        assert_eq!(parse_mode_env(None).unwrap(), None);
        assert_eq!(parse_mode_env(Some(" Enforce ")).unwrap(), None);
        assert_eq!(
            parse_mode_env(Some("OBSERVE")).unwrap(),
            Some(HarrietMode::Observe)
        );
    }

    #[test]
    fn mode_precedence_explicit_config_and_env_observe() {
        let tmp = tempdir().unwrap();
        let cfg = tmp.path().join(".harriet.yaml");

        assert_eq!(
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), None)
                .unwrap()
                .config
                .mode,
            HarrietMode::Enforce
        );
        assert_eq!(
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), Some("observe"))
                .unwrap()
                .config
                .mode,
            HarrietMode::Observe
        );

        fs::write(&cfg, "version: 1\nmode: observe\n").unwrap();
        assert_eq!(
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), None)
                .unwrap()
                .config
                .mode,
            HarrietMode::Observe
        );
        assert_eq!(
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), Some("enforce"))
                .unwrap()
                .config
                .mode,
            HarrietMode::Observe
        );

        fs::write(&cfg, "version: 1\nmode: enforce\n").unwrap();
        assert_eq!(
            load_effective_config_with_mode_env(tmp.path(), tmp.path(), Some("observe"))
                .unwrap()
                .config
                .mode,
            HarrietMode::Observe
        );
    }

    #[test]
    fn diagnostic_level_filtering_is_stderr_only_and_cached_config_is_optional() {
        assert_eq!(LogLevel::parse(" OFF "), Some(LogLevel::Off));
        assert_eq!(LogLevel::parse("Error"), Some(LogLevel::Error));
        assert_eq!(LogLevel::parse("warn"), Some(LogLevel::Warn));
        assert_eq!(LogLevel::parse("info"), Some(LogLevel::Info));
        assert_eq!(LogLevel::parse("DEBUG"), Some(LogLevel::Debug));
        assert_eq!(LogLevel::parse("verbose"), None);

        // Default (unset or invalid) is `warn`: errors and warnings are emitted.
        for env in [None, Some("bogus")] {
            assert!(level_enabled(LogLevel::Error, env));
            assert!(level_enabled(LogLevel::Warn, env));
            assert!(!level_enabled(LogLevel::Info, env));
            assert!(!level_enabled(LogLevel::Debug, env));
        }
        assert!(level_enabled(LogLevel::Error, Some("error")));
        assert!(!level_enabled(LogLevel::Warn, Some("error")));
        assert!(level_enabled(LogLevel::Warn, Some("warn")));
        assert!(!level_enabled(LogLevel::Info, Some("warn")));
        assert!(level_enabled(LogLevel::Info, Some("info")));
        assert!(!level_enabled(LogLevel::Debug, Some("info")));
        assert!(level_enabled(LogLevel::Debug, Some("debug")));
        assert!(!level_enabled(LogLevel::Error, Some("off")));
        assert!(!level_enabled(LogLevel::Debug, Some("off")));
        assert!(!level_enabled(LogLevel::Off, Some("debug")));

        // The helper only writes to stderr, never stdout.
        diagnostic(LogLevel::Error, format_args!("unit-test diagnostic"));
    }

    #[test]
    fn warns_about_shadowed_config_candidates() {
        let tmp = tempdir().unwrap();
        let selected = tmp.path().join(".harriet.yaml");
        let shadowed = tmp.path().join("rules.yaml");
        fs::write(&selected, "version: 1\nmode: observe\n").unwrap();
        fs::write(&shadowed, "version: 1\nmode: enforce\n").unwrap();
        let candidates = resolve_project_config_candidates(tmp.path());

        let mut sources = Vec::new();
        let mut warnings = Vec::new();
        let cfg = load_first_existing_config(
            &candidates,
            HarrietConfig::default(),
            &mut sources,
            &mut warnings,
        )
        .unwrap();
        assert_eq!(sources, vec![selected.clone()]);
        assert_eq!(cfg.mode, HarrietMode::Observe);
        assert_eq!(
            warnings,
            vec![format!(
                "Shadowed config ignored: {} (using {})",
                shadowed.display(),
                selected.display()
            )]
        );
    }
}
