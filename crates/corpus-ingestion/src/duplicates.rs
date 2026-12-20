//! Reviewable exact, near and passage duplicate detection for local PG-19 objects.
use lexicon_atlas_tokenizer::{normalize, tokenize};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

static START: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?im)^.*\*\*\* START OF[^\r\n]*(?:\r?\n|$)").unwrap());
static END: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?im)^.*\*\*\* END OF[^\r\n]*").unwrap());
static SENTENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r##"[^.!?]+(?:[.!?]+['"’”)]*|$)"##).unwrap());

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn hash_word(word: &str) -> u64 {
    // Stable FNV-1a, independent of the process hash seed.
    word.as_bytes().iter().fold(0xcbf29ce484222325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
    })
}

fn mix(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

fn shingles(tokens: &[String], size: usize) -> BTreeSet<u64> {
    tokens
        .windows(size)
        .map(|window| {
            window.iter().fold(0x9e3779b97f4a7c15_u64, |h, word| {
                mix(h.rotate_left(7) ^ hash_word(word))
            })
        })
        .collect()
}

fn signature(shingles: &BTreeSet<u64>) -> Vec<u64> {
    (0..64_u64)
        .map(|seed| {
            shingles
                .iter()
                .map(|h| mix(*h ^ mix(seed.wrapping_add(0x9e3779b97f4a7c15))))
                .min()
                .unwrap_or(u64::MAX)
        })
        .collect()
}

fn body(text: &str) -> (usize, usize) {
    let a = START.find(text).map_or(0, |m| m.end());
    let b = END.find_at(text, a).map_or(text.len(), |m| m.start());
    (a, b)
}

struct Book {
    id: String,
    split: String,
    title: String,
    hash: String,
    path: PathBuf,
    shingle_count: usize,
    signature: Vec<u64>,
}

fn passages(text: &str, id: &str, minimum: usize, index: &mut BTreeMap<String, Vec<Value>>) {
    let (a, b) = body(text);
    let mut offset = a;
    for line in text[a..b].split_inclusive('\n') {
        for sentence in SENTENCE.find_iter(line) {
            let raw = sentence.as_str();
            let left = raw.len() - raw.trim_start().len();
            let right = raw.trim_end().len();
            if left >= right {
                continue;
            }
            let words = tokenize(&raw[left..right]);
            if words.len() < minimum {
                continue;
            }
            let key = sha(words.join(" ").as_bytes());
            let start = offset + sentence.start() + left;
            let end = offset + sentence.start() + right;
            let rows = index.entry(key).or_default();
            // One occurrence per book is enough to identify cross-book repetition.
            if !rows.iter().any(|r| r["book_id"] == id) {
                rows.push(json!({"book_id": id, "source_start": start, "source_end": end,
                    "passage_id": format!("pg19:{id}:{start}-{end}"), "text": normalize(&raw[left..right])}));
            }
        }
        offset += line.len();
    }
}

/// Report candidates without changing any source files. Near matches use MinHash bands
/// followed by exact shingle Jaccard verification.
pub fn report(
    root: &Path,
    threshold: f64,
    shingle_size: usize,
    passage_min: Option<usize>,
) -> Result<Value, String> {
    if !(0.0 < threshold && threshold <= 1.0) || shingle_size == 0 || passage_min == Some(0) {
        return Err("threshold must be in (0,1] and sizes must be positive".into());
    }
    let (titles, metadata_hash) = crate::corpus::metadata(root)?;
    let mut paths: Vec<(u64, String, PathBuf)> = Vec::new();
    for split in ["train", "validation", "test"] {
        let dir = root.join(split);
        if !dir.exists() {
            continue;
        }
        for entry in fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let path = entry.map_err(|e| e.to_string())?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("txt") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(number) = id.parse::<u64>() else {
                continue;
            };
            if !titles.contains_key(id) {
                continue;
            }
            paths.push((number, split.to_owned(), path));
        }
    }
    paths.sort();
    let mut seen_ids = BTreeSet::new();
    let mut books = Vec::new();
    let mut passage_index = BTreeMap::new();
    for (number, split, path) in paths {
        let id = number.to_string();
        if !seen_ids.insert(id.clone()) {
            return Err(format!("book {id} occurs in multiple splits"));
        }
        let bytes = fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let text = std::str::from_utf8(&bytes).map_err(|e| format!("{}: {e}", path.display()))?;
        if bytes.contains(&0) {
            return Err(format!("{} contains NUL bytes", path.display()));
        }
        let (a, b) = body(text);
        let words = tokenize(&text[a..b]);
        let grams = shingles(&words, shingle_size);
        let sig = signature(&grams);
        if let Some(minimum) = passage_min {
            passages(text, &id, minimum, &mut passage_index);
        }
        books.push(Book {
            title: titles[&id].clone(),
            id,
            split,
            hash: sha(&bytes),
            path,
            shingle_count: grams.len(),
            signature: sig,
        });
    }
    if books.is_empty() {
        return Err("no metadata-matched source books found".into());
    }
    let mut exact: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut bands: HashMap<(usize, Vec<u64>), Vec<usize>> = HashMap::new();
    let mut candidates = BTreeSet::new();
    for (i, book) in books.iter().enumerate() {
        let group = exact.entry(book.hash.clone()).or_default();
        for &j in group.iter() {
            candidates.insert((j, i));
        }
        group.push(i);
        if book.shingle_count == 0 {
            continue;
        }
        for (band, values) in book.signature.chunks(4).enumerate() {
            let bucket = bands.entry((band, values.to_vec())).or_default();
            for &j in bucket.iter() {
                candidates.insert((j, i));
            }
            bucket.push(i);
        }
    }
    let mut matches = Vec::new();
    let mut verified = BTreeMap::new();
    for (a, b) in candidates {
        let left = &books[a];
        let right = &books[b];
        let same = left.hash == right.hash;
        let similarity = if same {
            1.0
        } else {
            let load = |book: &Book| -> Result<BTreeSet<u64>, String> {
                let text = fs::read_to_string(&book.path).map_err(|e| e.to_string())?;
                if sha(text.as_bytes()) != book.hash {
                    return Err(format!("source changed while reviewing book {}", book.id));
                }
                let (a, b) = body(&text);
                Ok(shingles(&tokenize(&text[a..b]), shingle_size))
            };
            let a_grams = load(left)?;
            let b_grams = load(right)?;
            let intersection = a_grams.intersection(&b_grams).count();
            let union = a_grams.len() + b_grams.len() - intersection;
            if union > 0 {
                intersection as f64 / union as f64
            } else {
                0.0
            }
        };
        if !same && similarity < threshold {
            continue;
        }
        let title_match = tokenize(&left.title) == tokenize(&right.title);
        matches.push(json!({"book_ids": [&left.id, &right.id], "similarity": similarity,
            "kind": if same { "exact" } else if title_match { "possible-repeated-edition" } else { "near" },
            "same_normalized_title": title_match}));
        verified.insert((a, b), (same, similarity));
    }
    // Each suggestion points to a retained book with a directly verified match.
    let mut retained = Vec::new();
    let mut suggestions = Vec::new();
    for i in 0..books.len() {
        if let Some((j, (same, score))) = retained
            .iter()
            .find_map(|&j| verified.get(&(j, i)).map(|v| (j, *v)))
        {
            suggestions.push(
                json!({"book_id": books[i].id, "representative_id": books[j].id,
                "reason": if same { "exact" } else { "near" }, "similarity": score}),
            );
        } else {
            retained.push(i);
        }
    }
    let documents: Vec<_> = books
        .iter()
        .map(|b| {
            json!({"id": b.id, "split": b.split,
        "title": b.title, "sha256": b.hash, "shingle_count": b.shingle_count})
        })
        .collect();
    let duplicate_passages: Vec<_> = passage_index
        .into_iter()
        .filter(|(_, rows)| rows.len() > 1)
        .map(|(hash, rows)| json!({"normalized_sha256": hash, "occurrences": rows}))
        .collect();
    Ok(
        json!({"schema_version": 1, "metadata_sha256": metadata_hash,
        "configuration": {"near_threshold": threshold, "shingle_size": shingle_size,
            "minhash_rows": 64, "band_rows": 4, "minimum_passage_tokens": passage_min},
        "documents": documents, "matches": matches, "suggested_exclusions": suggestions,
        "duplicate_passages": duplicate_passages,
        "limitations": ["MinHash candidate selection can miss near matches.",
            "Repeated edition labels are candidates based on matching titles and text similarity.",
            "Suggestions require review; no source files are removed."]}),
    )
}
