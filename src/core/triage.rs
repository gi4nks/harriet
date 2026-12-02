use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Band {
    Pass,
    Nudge,
    Block,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TurnFacts {
    pub event: String,
    pub host: String,
    pub session: String,
    pub tool: Option<String>,
    pub args: Option<String>,
    pub prompt: String,
    pub prompt_tokens: usize,
    pub has_deictic: bool,
    pub intent: String,
    pub completion_claim: bool,
    pub verification_missing: bool,
    pub same_failure_count: usize,
    pub edits_since_test: usize,
    pub source_touched: bool,
    pub substantive: bool,
    pub tests_untouched: bool,
    pub specs_present: bool,
    pub specs_untouched: bool,
    pub changelog_untouched: bool,
    pub touched_files: Vec<String>,
}

const DEICTIC_EN: &[&str] = &[
    "this", "that", "it", "these", "those", "here", "there", "same",
];
const DEICTIC_IT: &[&str] = &[
    "questo", "questa", "quello", "quella", "qui", "lì", "stesso", "lo",
];

pub fn triage_prompt(prompt: &str, locales: &[String]) -> (usize, bool, String, bool) {
    let lower = prompt.to_ascii_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let token_count = words.len();

    let check_it = locales.iter().any(|l| l == "it");
    let has_deictic = words.iter().any(|w| {
        let clean = w.trim_matches(|c: char| !c.is_alphanumeric());
        DEICTIC_EN.contains(&clean) || (check_it && DEICTIC_IT.contains(&clean))
    });

    let intent = if lower.contains("fix") || lower.contains("bug") || lower.contains("errore") {
        "fix"
    } else if lower.contains("implement")
        || lower.contains("add")
        || lower.contains("aggiungi")
        || lower.contains("crea")
    {
        "implement"
    } else if lower.contains("refactor") {
        "refactor"
    } else {
        "general"
    }
    .to_string();

    let completion_claim = [
        "done",
        "completed",
        "finished",
        "all tests pass",
        "fatto",
        "completato",
        "pronto",
    ]
    .iter()
    .any(|pat| lower.contains(pat));

    (token_count, has_deictic, intent, completion_claim)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triages_prompt_tokens_deictics_intent_and_completion() {
        let (tok, deictic, intent, done) = triage_prompt("fix this bug", &["en".into()]);
        assert_eq!(tok, 3);
        assert!(deictic);
        assert_eq!(intent, "fix");
        assert!(!done);

        let (_, _, _, done_it) =
            triage_prompt("fatto tutto, completato!", &["en".into(), "it".into()]);
        assert!(done_it);
    }
}
