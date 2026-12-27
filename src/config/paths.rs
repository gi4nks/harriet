use std::path::{Path, PathBuf};

pub const PROJECT_CONFIG_FILENAMES: &[&str] = &[
    ".harriet.yaml",
    ".harriet.yml",
    ".harriet.json",
    "rules.yaml",
];
const GLOBAL_FILENAMES: &[&str] = &["config.yaml", "config.yml", "config.json", "rules.yaml"];

pub fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."))
}

pub fn expand_home(file_path: &str, home: &Path) -> PathBuf {
    if file_path == "~" {
        return home.to_path_buf();
    }
    if let Some(rest) = file_path
        .strip_prefix("~/")
        .or_else(|| file_path.strip_prefix("~\\"))
    {
        return home.join(rest);
    }
    PathBuf::from(file_path)
}

pub fn resolve_global_config_candidates(home: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(explicit) = std::env::var("HARRIET_CONFIG") {
        let t = explicit.trim();
        if !t.is_empty() {
            candidates.push(expand_home(t, home));
        }
    }
    let dir_env = std::env::var("HARRIET_CONFIG_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("HARRIET_HOME")
                .ok()
                .filter(|s| !s.trim().is_empty())
        });
    if let Some(d) = dir_env {
        let base = expand_home(d.trim(), home);
        for f in GLOBAL_FILENAMES {
            candidates.push(base.join(f));
        }
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        let t = xdg.trim();
        if !t.is_empty() {
            let base = expand_home(t, home).join("harriet");
            for f in GLOBAL_FILENAMES {
                candidates.push(base.join(f));
            }
        }
    }
    let default_dir = home.join(".config").join("harriet");
    for f in GLOBAL_FILENAMES {
        candidates.push(default_dir.join(f));
    }
    // Legacy fallback retained for seamless upgrades.
    candidates.push(home.join(".harriet").join("rules.yaml"));
    candidates
}

pub fn resolve_project_config_candidates(cwd: &Path) -> Vec<PathBuf> {
    PROJECT_CONFIG_FILENAMES
        .iter()
        .map(|name| cwd.join(name))
        .collect()
}

/// Existing lower-priority config files ignored in favor of `selected`.
pub fn shadowed_config_candidates<'a>(candidates: &'a [PathBuf], selected: &Path) -> Vec<&'a Path> {
    let mut after_selected = false;
    let mut shadowed = Vec::new();
    for cand in candidates {
        if after_selected && cand.is_file() {
            shadowed.push(cand.as_path());
        }
        if cand == selected {
            after_selected = true;
        }
    }
    shadowed
}

pub fn resolve_state_dir(configured: Option<&str>, home: &Path) -> PathBuf {
    if let Some(cfg) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return expand_home(cfg, home);
    }
    if let Ok(d) = std::env::var("HARRIET_STATE_DIR") {
        if !d.trim().is_empty() {
            return expand_home(d.trim(), home);
        }
    }
    if let Ok(h) = std::env::var("HARRIET_HOME") {
        if !h.trim().is_empty() {
            return expand_home(h.trim(), home).join("ledger");
        }
    }
    if let Ok(xdg) = std::env::var("XDG_STATE_HOME") {
        if !xdg.trim().is_empty() {
            return expand_home(xdg.trim(), home).join("harriet").join("ledger");
        }
    }
    home.join(".harriet").join("ledger")
}

pub fn resolve_cache_dir(configured: Option<&str>, home: &Path) -> PathBuf {
    if let Some(cfg) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        return expand_home(cfg, home);
    }
    if let Ok(d) = std::env::var("HARRIET_CACHE_DIR") {
        if !d.trim().is_empty() {
            return expand_home(d.trim(), home);
        }
    }
    std::env::temp_dir().join("harriet")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_tilde_and_resolves_project_candidates() {
        let h = Path::new("/tmp/fakehome");
        assert_eq!(expand_home("~", h), h);
        assert_eq!(expand_home("~/a/b", h), h.join("a/b"));
        assert_eq!(expand_home("/abs/path", h), PathBuf::from("/abs/path"));

        let proj = resolve_project_config_candidates(Path::new("/repo"));
        assert_eq!(proj[0], PathBuf::from("/repo/.harriet.yaml"));
        assert_eq!(proj[3], PathBuf::from("/repo/rules.yaml"));
    }

    #[test]
    fn resolves_state_and_cache_dirs() {
        let h = Path::new("/tmp/fakehome");
        assert_eq!(
            resolve_state_dir(Some("~/custom-ledger"), h),
            h.join("custom-ledger")
        );
        assert_eq!(
            resolve_cache_dir(Some("/tmp/hcache"), h),
            PathBuf::from("/tmp/hcache")
        );
    }

    #[test]
    fn reports_only_existing_lower_priority_candidates() {
        let tmp = tempfile::tempdir().unwrap();
        let first = tmp.path().join(".harriet.yaml");
        let second = tmp.path().join(".harriet.yml");
        let third = tmp.path().join("rules.yaml");
        std::fs::write(&first, "version: 1\n").unwrap();
        std::fs::write(&third, "version: 1\n").unwrap();
        let candidates = vec![first.clone(), second, third.clone()];

        assert_eq!(
            shadowed_config_candidates(&candidates, &first),
            vec![third.as_path()]
        );
        assert!(shadowed_config_candidates(&candidates, &third).is_empty());
    }
}
