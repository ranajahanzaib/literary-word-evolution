use rayon::prelude::*;
use regex::Regex;
use std::collections::BTreeMap;
use std::sync::LazyLock;
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;

pub mod corpus;
pub mod download;
pub mod duplicates;
pub mod segmentation;

/// Full Unicode case folding after canonical normalization.
pub fn fold(text: &str) -> String {
    text.nfc().collect::<String>().case_fold().collect()
}

static WORDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{L}\p{Nl}\p{No}]+(?:['’][\p{L}\p{Nl}\p{No}]+)?(?:-[\p{L}\p{Nl}\p{No}]+)*")
        .expect("word expression is valid")
});
static PLACEHOLDERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>")
        .expect("placeholder expression is valid")
});

/// Canonically normalize text and collapse whitespace without changing spelling.
pub fn normalize(text: &str) -> String {
    text.nfc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Tokenize NFC text using Unicode full case folding, preserving internal apostrophes and hyphens.
pub fn tokenize(text: &str) -> Vec<String> {
    let without_placeholders = PLACEHOLDERS.replace_all(text, " ");
    let normalized = without_placeholders.nfc().collect::<String>();
    WORDS
        .find_iter(&normalized)
        .map(|matched| matched.as_str().case_fold().collect::<String>())
        .collect()
}

/// Count terms for each document independently and in parallel, returning stable key order.
pub fn count_documents(documents: &[String]) -> Vec<BTreeMap<String, u64>> {
    documents
        .par_iter()
        .map(|text| {
            let mut counts = BTreeMap::new();
            for token in tokenize(text) {
                *counts.entry(token).or_insert(0) += 1;
            }
            counts
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{count_documents, normalize, tokenize};

    #[test]
    fn normalizes_canonically_without_modernizing_spelling() {
        assert_eq!(normalize("e\u{301}\nolde-fashioned"), "é olde-fashioned");
    }

    #[test]
    fn folds_unicode_and_preserves_historical_punctuation() {
        assert_eq!(
            tokenize("Long ſ ſeaſon; STRAẞE, O’Neill, well-known!"),
            ["long", "s", "season", "strasse", "o’neill", "well-known"]
        );
    }

    #[test]
    fn excludes_numbers_underscores_and_placeholder_brackets() {
        assert_eq!(
            tokenize("<censored> 1812 word_2 ⅓ word"),
            ["word", "⅓", "word"]
        );
    }

    #[test]
    fn parallel_document_counts_are_deterministic_and_match_tokenization() {
        let documents = vec!["ſea sea sea".to_owned(), "old old-new".to_owned()];
        let expected = count_documents(&documents);
        assert_eq!(expected, count_documents(&documents));
        assert_eq!(expected[0].get("sea"), Some(&3));
        assert_eq!(expected[1].get("old-new"), Some(&1));
    }
}
