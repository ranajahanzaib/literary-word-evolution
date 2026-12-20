//! Source sentences with half-open byte offsets into the original UTF-8 object.
use regex::Regex;
use std::sync::LazyLock;

static START: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\*\*\* start of").unwrap());
static END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\*\*\* end of").unwrap());
static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>").unwrap()
});
static SENTENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r##"[^.!?]+(?:[.!?]+['"’”)]*|$)"##).unwrap());

pub fn clean_body(text: &str) -> &str {
    let start = START
        .find(text)
        .and_then(|m| text[m.start()..].find('\n').map(|n| m.start() + n + 1))
        .unwrap_or(0);
    let end = END.find_at(text, start).map_or(text.len(), |m| m.start());
    &text[start..end]
}

pub fn sentences(text: &str) -> impl Iterator<Item = (String, usize, usize)> + '_ {
    let body = clean_body(text);
    let start = body.as_ptr() as usize - text.as_ptr() as usize;
    let mut cursor = start;
    body.split_inclusive('\n').flat_map(move |line| {
        let base = cursor;
        cursor += line.len();
        // Preserve byte positions while excluding placeholder content.
        let masked =
            PLACEHOLDER.replace_all(line, |m: &regex::Captures<'_>| " ".repeat(m[0].len()));
        let mut rows = Vec::new();
        for m in SENTENCE.find_iter(&masked) {
            let raw = m.as_str();
            let left = raw.len() - raw.trim_start().len();
            let right = raw.trim_end().len();
            if left >= right {
                continue;
            }
            let normalized = raw[left..right]
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            rows.push((
                normalized,
                base + m.start() + left,
                base + m.start() + right,
            ));
        }
        rows
    })
}
