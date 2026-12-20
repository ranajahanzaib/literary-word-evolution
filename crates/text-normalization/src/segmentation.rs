//! Source mapped text analysis. All offsets are half-open UTF-8 byte offsets.
use regex::Regex;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

static START: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?im)^.*\*\*\* START OF[^\r\n]*(?:\r?\n|$)").unwrap());
static END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?im)^.*\*\*\* END OF[^\r\n]*").unwrap());
static PLACEHOLDER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>").unwrap()
});
static BREAK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\r?\n[\t \r]*\n(?:[\t \r]*\n)*").unwrap());
static CHAPTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?im)^[\t ]*(?:chapter|book|part|canto)[\t ]+(?:[ivxlcdm]+|[0-9]+|one|two|three|four|five|six|seven|eight|nine|ten)\b[^\r\n]*").unwrap()
});
static SENTENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r##"[^.!?]+(?:[.!?]+['"’”)]*|$)"##).unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"[\p{L}\p{Nl}\p{No}]+(?:['’][\p{L}\p{Nl}\p{No}]+)?(?:-[\p{L}\p{Nl}\p{No}]+)*")
        .unwrap()
});
static OCR: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\u{FFFD}+|[^\p{L}\p{N}\s.,;:!?'"’“”()\-—–\[\]]{3,}|\p{L}+-\r?\n\p{L}+"#).unwrap()
});

#[derive(Clone, Debug)]
struct Mapping {
    normalized_start: usize,
    normalized_end: usize,
    source_start: usize,
    source_end: usize,
}

fn normalize_body(source: &str, start: usize, end: usize) -> (String, Vec<Mapping>) {
    let placeholders: Vec<_> = PLACEHOLDER
        .find_iter(&source[start..end])
        .map(|m| (start + m.start(), start + m.end()))
        .collect();
    let mut next_placeholder = 0;
    let mut normalized = String::new();
    let mut mapping: Vec<Mapping> = Vec::new();
    for (offset, grapheme) in source[start..end].grapheme_indices(true) {
        let a = start + offset;
        let b = a + grapheme.len();
        while next_placeholder < placeholders.len() && placeholders[next_placeholder].1 <= a {
            next_placeholder += 1;
        }
        let removed = next_placeholder < placeholders.len()
            && a < placeholders[next_placeholder].1
            && b > placeholders[next_placeholder].0;
        let value = if removed || grapheme.chars().all(char::is_whitespace) {
            " ".to_owned()
        } else {
            grapheme.nfc().collect::<String>()
        };
        if value == " " && normalized.ends_with(' ') {
            if let Some(last) = mapping.last_mut() {
                last.source_end = b;
            }
            continue;
        }
        if value == " " && normalized.is_empty() {
            continue;
        }
        let n = normalized.len();
        normalized.push_str(&value);
        mapping.push(Mapping {
            normalized_start: n,
            normalized_end: normalized.len(),
            source_start: a,
            source_end: b,
        });
    }
    if normalized.ends_with(' ') {
        normalized.pop();
        mapping.pop();
    }
    (normalized, mapping)
}

fn source_range(mapping: &[Mapping], start: usize, end: usize) -> Option<(usize, usize)> {
    let first = mapping.partition_point(|m| m.normalized_end <= start);
    let last = mapping.partition_point(|m| m.normalized_start < end);
    if first >= last || last > mapping.len() {
        return None;
    }
    Some((mapping[first].source_start, mapping[last - 1].source_end))
}

fn normalized_range(mapping: &[Mapping], start: usize, end: usize) -> Option<(usize, usize)> {
    let first = mapping.partition_point(|m| m.source_end <= start);
    let last = mapping.partition_point(|m| m.source_start < end);
    if first >= last || last > mapping.len() {
        return None;
    }
    Some((
        mapping[first].normalized_start,
        mapping[last - 1].normalized_end,
    ))
}

fn trim_range(text: &str, start: usize, end: usize) -> Option<(usize, usize)> {
    let part = &text[start..end];
    let left = part.len() - part.trim_start().len();
    let right = part.trim_end().len();
    (left < right).then_some((start + left, start + right))
}

/// Read explicit form-to-analysis mappings. TSV has one original and one analysis form per line.
pub fn read_lexicon(path: &Path) -> Result<BTreeMap<String, String>, String> {
    let source = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut result = BTreeMap::new();
    for (index, line) in source.lines().enumerate() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let fields: Vec<_> = line.split('\t').map(str::trim).collect();
        if fields.len() != 2 || fields.iter().any(|s| s.is_empty()) {
            return Err(format!(
                "{}:{}: expected two tab separated forms",
                path.display(),
                index + 1
            ));
        }
        let key = lexicon_atlas_tokenizer::fold(fields[0]);
        if result.insert(key, fields[1].to_owned()).is_some() {
            return Err(format!("{}:{}: duplicate form", path.display(), index + 1));
        }
    }
    Ok(result)
}

/// Analyze a book while retaining the source and its normalized byte mapping.
pub fn segment(
    source: &str,
    book_id: &str,
    case_sensitive: bool,
    variants: &BTreeMap<String, String>,
    lemmas: &BTreeMap<String, String>,
) -> Value {
    let start_marker = START.find(source);
    let body_start = start_marker.map_or(0, |m| m.end());
    let end_marker = END.find_at(source, body_start);
    let body_end = end_marker.map_or(source.len(), |m| m.start());
    let (normalized, mapping) = normalize_body(source, body_start, body_end);
    let chapters: Vec<_> = CHAPTER
        .find_iter(&source[body_start..body_end])
        .map(|m| (body_start + m.start(), body_start + m.end()))
        .collect();
    let chapter_rows: Vec<_> = chapters
        .iter()
        .filter_map(|&(a, b)| {
            let (n, m) = normalized_range(&mapping, a, b)?;
            Some(
                json!({"id": format!("{book_id}:chapter:{a}-{b}"), "text": &normalized[n..m],
            "source_start": a, "source_end": b, "normalized_start": n, "normalized_end": m}),
            )
        })
        .collect();

    // Blank lines delimit paragraphs. Identifiable chapter headings also form boundaries.
    let mut boundaries = vec![body_start, body_end];
    for m in BREAK.find_iter(&source[body_start..body_end]) {
        boundaries.extend([body_start + m.start(), body_start + m.end()]);
    }
    for &(a, b) in &chapters {
        boundaries.extend([a, b]);
    }
    boundaries.sort_unstable();
    boundaries.dedup();
    let mut paragraphs = Vec::new();
    let mut sentences = Vec::new();
    let mut tokens = Vec::new();
    for window in boundaries.windows(2) {
        let Some((a, b)) = trim_range(source, window[0], window[1]) else {
            continue;
        };
        let Some((n, m)) = normalized_range(&mapping, a, b) else {
            continue;
        };
        let Some((n, m)) = trim_range(&normalized, n, m) else {
            continue;
        };
        let paragraph_id = format!("{book_id}:paragraph:{a}-{b}");
        let chapter = chapters
            .iter()
            .rposition(|(start, _)| *start <= a)
            .map(|i| format!("{book_id}:chapter:{}-{}", chapters[i].0, chapters[i].1));
        paragraphs.push(json!({"id": paragraph_id, "chapter_id": chapter,
            "source_start": a, "source_end": b, "normalized_start": n, "normalized_end": m}));
        for sentence in SENTENCE.find_iter(&normalized[n..m]) {
            let Some((sn, sm)) = trim_range(&normalized, n + sentence.start(), n + sentence.end())
            else {
                continue;
            };
            let Some((sa, sb)) = source_range(&mapping, sn, sm) else {
                continue;
            };
            let sentence_id = format!("{book_id}:sentence:{sa}-{sb}");
            sentences.push(json!({"id": sentence_id, "paragraph_id": paragraph_id,
                "source_start": sa, "source_end": sb, "normalized_start": sn, "normalized_end": sm}));
            for word in WORD.find_iter(&normalized[sn..sm]) {
                let wn = sn + word.start();
                let wm = sn + word.end();
                let Some((wa, wb)) = source_range(&mapping, wn, wm) else {
                    continue;
                };
                let original = &normalized[wn..wm];
                let folded = lexicon_atlas_tokenizer::fold(original);
                let analysis = if case_sensitive {
                    original.to_owned()
                } else {
                    folded.clone()
                };
                let variant = variants.get(&folded).cloned();
                let lemma = lemmas
                    .get(&lexicon_atlas_tokenizer::fold(
                        variant.as_deref().unwrap_or(&folded),
                    ))
                    .cloned();
                tokens.push(json!({"id": format!("{book_id}:token:{wa}-{wb}"), "sentence_id": sentence_id,
                    "source_start": wa, "source_end": wb, "normalized_start": wn, "normalized_end": wm,
                    "form": original, "analysis": lemma.as_ref().or(variant.as_ref()).unwrap_or(&analysis),
                    "variant_group": variant, "lemma": lemma}));
            }
        }
    }
    let placeholders: Vec<_> = PLACEHOLDER
        .find_iter(source)
        .map(|m| json!({"source_start": m.start(), "source_end": m.end()}))
        .collect();
    let ocr: Vec<_> = OCR.find_iter(&source[body_start..body_end])
        .map(|m| json!({"source_start": body_start + m.start(), "source_end": body_start + m.end(), "text": m.as_str()})).collect();
    let language = whatlang::detect(&normalized).map(|info| json!({
        "code": info.lang().code(), "confidence": info.confidence(), "reliable": info.is_reliable()
    }));
    let offsets: Vec<_> = mapping
        .iter()
        .map(|m| {
            json!({
                "normalized_start": m.normalized_start, "normalized_end": m.normalized_end,
                "source_start": m.source_start, "source_end": m.source_end
            })
        })
        .collect();
    json!({"schema_version": 1, "book_id": book_id, "original": source, "normalized": normalized,
        "offset_unit": "utf8-byte", "offset_map": offsets, "body_source_range": [body_start,body_end],
        "gutenberg": {"start_detected": start_marker.is_some(), "end_detected": end_marker.is_some()},
        "configuration": {"case_sensitive": case_sensitive, "variant_mapping": !variants.is_empty(), "lemma_mapping": !lemmas.is_empty()},
        "language": language, "placeholder_ranges": placeholders, "ocr_candidates": ocr,
        "chapters": chapter_rows, "paragraphs": paragraphs, "sentences": sentences, "tokens": tokens})
}
