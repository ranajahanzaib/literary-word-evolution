use csv::ReaderBuilder;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn frequency_period_label(year: u64, width: u64) -> Result<String, String> {
    if ![1, 10, 25, 50, 100].contains(&width) {
        return Err(format!("unsupported frequency period width: {width}"));
    }
    let start = year / width * width;
    Ok(match width {
        1 => start.to_string(),
        10 | 100 => format!("{start}s"),
        _ => format!("{start}-{}", start + width - 1),
    })
}

pub(crate) fn metadata(root: &Path) -> Result<(BTreeMap<String, String>, String), String> {
    let path = root.join("metadata.csv");
    let bytes = fs::read(&path).map_err(|error| format!("read {}: {error}", path.display()))?;
    let mut reader = ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_reader(bytes.as_slice());
    let mut books = BTreeMap::new();
    for (line, row) in reader.records().enumerate() {
        let row = row.map_err(|error| format!("metadata.csv row {}: {error}", line + 1))?;
        if row.len() < 4 {
            return Err(format!(
                "metadata.csv row {} has {} columns; expected at least 4",
                line + 1,
                row.len()
            ));
        }
        let id = row[0].trim();
        if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(format!(
                "metadata.csv row {} has a non-numeric book identifier",
                line + 1
            ));
        }
        if row[1].trim().is_empty() || row[2].trim().is_empty() || row[3].trim().is_empty() {
            return Err(format!(
                "metadata.csv row {} has an empty title, date, or source URL",
                line + 1
            ));
        }
        if books.insert(id.to_owned(), row[1].to_string()).is_some() {
            return Err(format!(
                "metadata.csv contains duplicate book identifier {id}"
            ));
        }
    }
    Ok((books, sha256(&bytes)))
}

fn collect_partials(root: &Path, directory: &Path, found: &mut Vec<String>) -> Result<(), String> {
    let entries = fs::read_dir(directory)
        .map_err(|error| format!("read {}: {error}", directory.display()))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("list {}: {error}", directory.display()))?;
        let path = entry.path();
        if path.is_dir() {
            collect_partials(root, &path, found)?;
        } else if path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(".part"))
        {
            found.push(
                path.strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    Ok(())
}

/// Inspect locally downloaded PG-19 split objects and metadata.
pub fn inspect_corpus(root: &Path) -> Result<Value, String> {
    let (metadata_books, metadata_sha256) = metadata(root)?;
    let mut files = Vec::new();
    let mut errors = Vec::new();
    let mut present_ids = BTreeSet::new();
    let mut revision_parts = vec![format!("metadata:{metadata_sha256}")];
    let mut split_counts = BTreeMap::<String, usize>::new();

    for split in ["train", "validation", "test"] {
        let split_dir = root.join(split);
        if !split_dir.exists() {
            continue;
        }
        let entries = fs::read_dir(&split_dir)
            .map_err(|error| format!("read {}: {error}", split_dir.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("list {}: {error}", split_dir.display()))?;
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|ext| ext.to_str()) != Some("txt") {
                continue;
            }
            let id = path
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .to_owned();
            let relative = path
                .strip_prefix(root)
                .unwrap_or(&path)
                .to_string_lossy()
                .into_owned();
            let bytes = match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(error) => {
                    errors.push(format!("{relative}: cannot read: {error}"));
                    continue;
                }
            };
            let checksum = sha256(&bytes);
            let mut file_errors = Vec::new();
            if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_digit()) {
                file_errors.push("filename is not a numeric PG-19 identifier".to_owned());
            }
            if !metadata_books.contains_key(&id) {
                file_errors.push("identifier is absent from metadata.csv".to_owned());
            }
            if !present_ids.insert(id.clone()) {
                file_errors.push("identifier occurs in more than one split or file".to_owned());
            }
            if bytes.is_empty() {
                file_errors.push("file is empty".to_owned());
            }
            if bytes.contains(&0) {
                file_errors.push("file contains NUL bytes".to_owned());
            }
            if std::str::from_utf8(&bytes).is_err() {
                file_errors.push("file is not valid UTF-8".to_owned());
            }
            if !file_errors.is_empty() {
                errors.extend(
                    file_errors
                        .iter()
                        .map(|error| format!("{relative}: {error}")),
                );
            }
            *split_counts.entry(split.to_owned()).or_default() += 1;
            revision_parts.push(format!("{relative}:{checksum}"));
            files.push(json!({
                "id": id,
                "split": split,
                "relative_path": relative,
                "byte_size": bytes.len(),
                "sha256": checksum,
                "valid": file_errors.is_empty(),
                "errors": file_errors,
                "title": metadata_books.get(&id),
            }));
        }
    }

    let mut partials = Vec::new();
    collect_partials(root, root, &mut partials)?;
    partials.sort();
    errors.extend(
        partials
            .iter()
            .map(|path| format!("{path}: incomplete .part download remains")),
    );
    let missing_text_ids: Vec<_> = metadata_books
        .keys()
        .filter(|id| !present_ids.contains(*id))
        .cloned()
        .collect();
    let missing_text_count = missing_text_ids.len();
    revision_parts.sort();
    let revision = sha256(revision_parts.join("\n").as_bytes());
    files.sort_by(|left, right| {
        left["relative_path"]
            .as_str()
            .cmp(&right["relative_path"].as_str())
    });
    let mut files_by_checksum = BTreeMap::<String, Vec<String>>::new();
    for file in &files {
        if let (Some(checksum), Some(path)) =
            (file["sha256"].as_str(), file["relative_path"].as_str())
        {
            files_by_checksum
                .entry(checksum.to_owned())
                .or_default()
                .push(path.to_owned());
        }
    }
    let duplicate_groups: Vec<_> = files_by_checksum
        .into_iter()
        .filter(|(_, paths)| paths.len() > 1)
        .map(|(checksum, paths)| json!({"sha256": checksum, "files": paths}))
        .collect();
    let duplicate_text_file_count: usize = duplicate_groups
        .iter()
        .map(|group| group["files"].as_array().map_or(0, Vec::len))
        .sum();
    let duplicate_text_group_count = duplicate_groups.len();
    let files_count = files.len();
    let valid_files = files.iter().filter(|file| file["valid"] == true).count();

    Ok(json!({
        "format_version": 1,
        "source": "google-deepmind/pg19 local raw files",
        "source_revision": format!("sha256:{revision}"),
        "metadata": { "path": "metadata.csv", "sha256": metadata_sha256, "book_rows": metadata_books.len() },
        "software": { "name": "lexicon", "version": env!("CARGO_PKG_VERSION") },
        "files": files,
        "metadata_ids_without_local_text": missing_text_ids,
        "exact_duplicate_groups": duplicate_groups,
        "summary": {
            "file_count": files_count,
            "valid_file_count": valid_files,
            "metadata_book_count": metadata_books.len(),
            "metadata_ids_without_local_text_count": missing_text_count,
            "exact_duplicate_group_count": duplicate_text_group_count,
            "exact_duplicate_file_count": duplicate_text_file_count,
            "split_counts": split_counts,
            "partial_downloads": partials,
            "error_count": errors.len(),
            "errors": errors,
        }
    }))
}

/// Validate structural invariants in a generated starter analytical artifact.
pub fn validate_artifact(path: &Path) -> Result<Value, String> {
    let content = fs::read(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    let artifact: Value = serde_json::from_slice(&content)
        .map_err(|error| format!("parse {}: {error}", path.display()))?;
    let dataset = artifact
        .get("dataset")
        .ok_or("artifact is missing dataset metadata")?;
    let books = dataset
        .get("books")
        .and_then(Value::as_array)
        .ok_or("dataset.books must be an array")?;
    let periods = artifact
        .get("periods")
        .and_then(Value::as_array)
        .ok_or("periods must be an array")?;
    let declared_books = dataset
        .get("book_count")
        .and_then(Value::as_u64)
        .ok_or("dataset.book_count must be an integer")?;
    let declared_tokens = dataset
        .get("token_count")
        .and_then(Value::as_u64)
        .ok_or("dataset.token_count must be an integer")?;
    let period_width = dataset
        .get("frequency_period_width_years")
        .and_then(Value::as_u64)
        .unwrap_or(100);
    if ![1, 10, 25, 50, 100].contains(&period_width) {
        return Err(format!(
            "unsupported frequency period width: {period_width}"
        ));
    }
    if declared_books != books.len() as u64 {
        return Err(format!(
            "dataset.book_count={declared_books} but dataset.books has {} entries",
            books.len()
        ));
    }
    let mut unique_ids = BTreeSet::new();
    let mut expected_periods = BTreeMap::<String, (u64, u64)>::new();
    let mut book_periods = Vec::with_capacity(books.len());
    let mut tokens_per_book = Vec::with_capacity(books.len());
    let book_tokens = books.iter().try_fold(0_u64, |sum, book| {
        let tokens = book
            .get("tokens")
            .and_then(Value::as_u64)
            .ok_or("every book must have a non-negative integer token count")?;
        let id = book
            .get("id")
            .and_then(Value::as_str)
            .ok_or("every book must have an id")?;
        if !unique_ids.insert(id.to_owned()) {
            return Err(format!("book identifier {id} is duplicated"));
        }
        let year = book
            .get("year")
            .and_then(Value::as_i64)
            .filter(|year| *year > 0)
            .ok_or_else(|| format!("book {id} has an invalid reported publication year"))?;
        if !["train", "validation", "test"].contains(
            &book
                .get("split")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        ) {
            return Err(format!("book {id} has an unsupported split"));
        }
        let checksum = book
            .get("sha256")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if checksum.len() != 64 || !checksum.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(format!("book {id} has an invalid SHA-256"));
        }
        let period = frequency_period_label(year as u64, period_width)?;
        let expected = expected_periods.entry(period.clone()).or_default();
        expected.0 = expected
            .0
            .checked_add(tokens)
            .ok_or("book token total overflow")?;
        expected.1 = expected.1.checked_add(1).ok_or("book count overflow")?;
        book_periods.push(period);
        tokens_per_book.push(tokens);
        sum.checked_add(tokens)
            .ok_or_else(|| "dataset token total overflow".to_owned())
    })?;
    let mut observed_periods = BTreeMap::<String, (u64, u64)>::new();
    let period_tokens = periods.iter().try_fold(0_u64, |sum, period| {
        let tokens = period
            .get("tokens")
            .and_then(Value::as_u64)
            .ok_or("every period must have a non-negative token count")?;
        let period_books = period
            .get("books")
            .and_then(Value::as_u64)
            .ok_or("every period must have a book count")?;
        let label = period
            .get("period")
            .and_then(Value::as_str)
            .ok_or("every period must have a label")?;
        if period_books == 0 {
            return Err("periods with no books must be omitted".to_owned());
        }
        if observed_periods
            .insert(label.to_owned(), (tokens, period_books))
            .is_some()
        {
            return Err(format!("period {label} is duplicated"));
        }
        sum.checked_add(tokens)
            .ok_or_else(|| "period token total overflow".to_owned())
    })?;
    if book_tokens != declared_tokens || period_tokens != declared_tokens {
        return Err(format!(
            "token totals disagree: dataset={declared_tokens}, books={book_tokens}, periods={period_tokens}"
        ));
    }
    if expected_periods != observed_periods {
        return Err(
            "period labels, token totals, or book totals do not match the source books".to_owned(),
        );
    }
    if let Some(document_counts) = artifact.get("document_counts") {
        let counts = document_counts
            .as_object()
            .ok_or("document_counts must be an object")?;
        for (word, vector) in counts {
            let vector = vector
                .as_array()
                .ok_or_else(|| format!("document_counts.{word} must be an array"))?;
            if vector.len() != books.len() {
                return Err(format!(
                    "document_counts.{word} has {} entries; expected {}",
                    vector.len(),
                    books.len()
                ));
            }
            if vector.iter().any(|count| count.as_u64().is_none()) {
                return Err(format!(
                    "document_counts.{word} contains a non-integer or negative count"
                ));
            }
            let mut expected_counts = BTreeMap::<String, (u64, u64)>::new();
            for (index, value) in vector.iter().enumerate() {
                let count = value
                    .as_u64()
                    .ok_or_else(|| format!("document_counts.{word} has an invalid count"))?;
                if count > tokens_per_book[index] {
                    return Err(format!(
                        "document_counts.{word} exceeds the token total for a source book"
                    ));
                }
                let expected = expected_counts
                    .entry(book_periods[index].clone())
                    .or_default();
                expected.0 = expected
                    .0
                    .checked_add(count)
                    .ok_or_else(|| format!("document_counts.{word} total overflow"))?;
                expected.1 = expected
                    .1
                    .checked_add(u64::from(count > 0))
                    .ok_or_else(|| format!("document_counts.{word} book total overflow"))?;
            }
            let analysis = artifact
                .get("analyses")
                .and_then(Value::as_object)
                .and_then(|analyses| analyses.get(word))
                .ok_or_else(|| format!("analyses.{word} is missing"))?;
            let observed_counts = analysis
                .get("counts")
                .and_then(Value::as_object)
                .ok_or_else(|| format!("analyses.{word}.counts must be an object"))?;
            for (period, (expected_count, expected_books)) in &expected_counts {
                let observation = observed_counts.get(period);
                let (actual_count, actual_books) = if let Some(observation) = observation {
                    (
                        observation
                            .get("count")
                            .and_then(Value::as_u64)
                            .ok_or_else(|| {
                                format!("analyses.{word}.{period}.count must be an integer")
                            })?,
                        observation
                            .get("books_containing")
                            .and_then(Value::as_u64)
                            .ok_or_else(|| {
                                format!(
                                    "analyses.{word}.{period}.books_containing must be an integer"
                                )
                            })?,
                    )
                } else {
                    (0, 0)
                };
                if actual_count != *expected_count || actual_books != *expected_books {
                    return Err(format!(
                        "analyses.{word}.{period} does not match per-book document counts"
                    ));
                }
            }
            for period in observed_counts.keys() {
                if !expected_counts.contains_key(period) {
                    return Err(format!(
                        "analyses.{word} contains an unobserved period {period}"
                    ));
                }
            }
        }
    }
    Ok(
        json!({"valid": true, "book_count": books.len(), "token_count": declared_tokens, "period_count": periods.len(), "document_count_terms": artifact.get("document_counts").and_then(Value::as_object).map_or(0, |counts| counts.len()), "sha256": sha256(&content)}),
    )
}

#[cfg(test)]
mod tests {
    use super::{frequency_period_label, inspect_corpus, validate_artifact};
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_FIXTURE_ID: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "lexicon-fixture-{}-{nonce}-{}",
                std::process::id(),
                NEXT_FIXTURE_ID.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn corpus_manifest_hashes_split_objects_and_detects_partial_downloads() {
        let temp = TempDir::new();
        fs::write(
            temp.0.join("metadata.csv"),
            "123,Test title,1450,https://example.org/123\n456,Possible duplicate,1501,https://example.org/456\n789,Not downloaded,1601,https://example.org/789\n",
        )
        .unwrap();
        fs::create_dir_all(temp.0.join("train")).unwrap();
        fs::create_dir_all(temp.0.join("validation")).unwrap();
        fs::write(temp.0.join("train/123.txt"), "A historical text.\n").unwrap();
        fs::write(temp.0.join("validation/456.txt"), "A historical text.\n").unwrap();
        fs::write(temp.0.join("train/124.txt.part"), "partial").unwrap();
        let report = inspect_corpus(&temp.0).unwrap();
        assert_eq!(report["summary"]["file_count"], 2);
        assert_eq!(report["summary"]["valid_file_count"], 2);
        assert_eq!(
            report["summary"]["metadata_ids_without_local_text_count"],
            1
        );
        assert_eq!(report["metadata_ids_without_local_text"][0], "789");
        assert_eq!(report["summary"]["exact_duplicate_group_count"], 1);
        assert_eq!(report["summary"]["exact_duplicate_file_count"], 2);
        assert_eq!(
            report["summary"]["partial_downloads"][0],
            "train/124.txt.part"
        );
        assert_eq!(report["summary"]["error_count"], 1);
    }

    #[test]
    fn corpus_validation_reports_empty_and_corrupt_text_files() {
        let temp = TempDir::new();
        fs::write(
            temp.0.join("metadata.csv"),
            "100,Corrupt text,1750,https://example.org/100\n101,Empty text,1751,https://example.org/101\n",
        )
        .unwrap();
        fs::create_dir_all(temp.0.join("train")).unwrap();
        fs::write(temp.0.join("train/100.txt"), [0xff, 0x00]).unwrap();
        fs::write(temp.0.join("train/101.txt"), []).unwrap();
        let report = inspect_corpus(&temp.0).unwrap();
        assert_eq!(report["summary"]["file_count"], 2);
        assert_eq!(report["summary"]["valid_file_count"], 0);
        assert_eq!(report["summary"]["error_count"], 3);
    }

    #[test]
    fn artifact_validator_checks_period_and_book_token_totals() {
        let temp = TempDir::new();
        let path = temp.0.join("artifact.json");
        fs::write(&path, r#"{"dataset":{"book_count":1,"token_count":2,"books":[{"id":"1","year":1450,"split":"train","tokens":2,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]},"periods":[{"period":"1400s","tokens":2,"books":1}],"analyses":{"word":{"counts":{"1400s":{"count":2,"books_containing":1}}}},"document_counts":{"word":[2]}}"#).unwrap();
        assert_eq!(validate_artifact(&path).unwrap()["valid"], true);
        fs::write(&path, r#"{"dataset":{"book_count":1,"token_count":2,"books":[{"id":"1","year":1450,"split":"train","tokens":2,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]},"periods":[{"period":"1400s","tokens":1,"books":1}],"analyses":{"word":{"counts":{"1400s":{"count":2,"books_containing":1}}}},"document_counts":{"word":[2]}}"#).unwrap();
        assert!(
            validate_artifact(&path)
                .unwrap_err()
                .contains("token totals disagree")
        );
        fs::write(&path, r#"{"dataset":{"book_count":1,"token_count":2,"books":[{"id":"1","year":1450,"split":"train","tokens":2,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]},"periods":[{"period":"1400s","tokens":2,"books":1}],"analyses":{"word":{"counts":{"1400s":{"count":1,"books_containing":1}}}},"document_counts":{"word":[2]}}"#).unwrap();
        assert!(
            validate_artifact(&path)
                .unwrap_err()
                .contains("per-book document counts")
        );
    }

    #[test]
    fn frequency_period_labels_cover_supported_widths() {
        assert_eq!(frequency_period_label(1507, 1).unwrap(), "1507");
        assert_eq!(frequency_period_label(1507, 10).unwrap(), "1500s");
        assert_eq!(frequency_period_label(1507, 25).unwrap(), "1500-1524");
        assert_eq!(frequency_period_label(1507, 50).unwrap(), "1500-1549");
        assert_eq!(frequency_period_label(1507, 100).unwrap(), "1500s");
        assert!(frequency_period_label(1507, 5).is_err());
    }

    #[test]
    fn artifact_validator_uses_declared_frequency_period_width() {
        let temp = TempDir::new();
        let path = temp.0.join("decades.json");
        fs::write(&path, r#"{"dataset":{"book_count":1,"token_count":2,"frequency_period_width_years":10,"books":[{"id":"1","year":1512,"split":"train","tokens":2,"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]},"periods":[{"period":"1510s","tokens":2,"books":1}],"analyses":{},"document_counts":{}}"#).unwrap();
        assert_eq!(validate_artifact(&path).unwrap()["valid"], true);
        let invalid_width = fs::read_to_string(&path).unwrap().replace(
            "\"frequency_period_width_years\":10",
            "\"frequency_period_width_years\":5",
        );
        fs::write(&path, invalid_width).unwrap();
        assert!(
            validate_artifact(&path)
                .unwrap_err()
                .contains("unsupported frequency period width")
        );
    }
}
