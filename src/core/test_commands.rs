use crate::core::facts::cached_regex;

pub const DEFAULT_TEST_COMMAND_PATTERNS: &[&str] = &[
    r"\bcargo\s+(?:test|clippy)\b",
    r"\bnpm\s+test\b",
    r"\bnpm\s+run\s+(?:test|typecheck|lint)\b",
    r"\bpnpm\s+(?:test|vitest)\b",
    r"\byarn\s+test\b",
    r"\bvitest\b",
    r"\bpytest\b",
    r"\bgo\s+test\b",
    r"\bmake\s+(?:test|lint|fmt)\b",
];

pub fn is_test_command(cmd: &str, patterns: &[String]) -> bool {
    for pat in patterns {
        if let Some(re) = cached_regex(pat) {
            if re.is_match(cmd) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_common_test_runners() {
        let pats: Vec<String> = DEFAULT_TEST_COMMAND_PATTERNS
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(is_test_command("cargo test --all", &pats));
        assert!(is_test_command("npm test", &pats));
        assert!(is_test_command("make lint test", &pats));
        assert!(!is_test_command("rm -rf /tmp/x", &pats));
    }
}
