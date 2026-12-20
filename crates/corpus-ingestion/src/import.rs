//! Import PG-19 source objects and validate analysis inputs.
use crate::download::download_object;
use chrono::Utc;
use rayon::prelude::*;
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc;

pub const SOURCE: &str = "https://storage.googleapis.com/deepmind-gutenberg";
pub fn now() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}
pub fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub fn file_hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut digest = Sha256::new();
    let mut buf = [0_u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        digest.update(&buf[..n]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}
pub fn read_json(path: &Path) -> Result<Value, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?)
        .map_err(|e| format!("{}: {e}", path.display()))
}
pub fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let part = path.with_extension("json.part");
    fs::write(
        &part,
        serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(part, path).map_err(|e| e.to_string())
}

pub fn import(
    metadata: &Path,
    raw: &Path,
    manifest_path: &Path,
    workers: usize,
    retries: usize,
    ids: &[String],
    limit: Option<usize>,
    refresh: bool,
) -> Result<Value, String> {
    if !(1..=8).contains(&workers)
        || !(1..=10).contains(&retries)
        || limit == Some(0)
        || (!ids.is_empty() && limit.is_some())
    {
        return Err("invalid workers, retries, or selection options".into());
    }
    let metadata_source = if metadata.is_file() {
        json!({"status":"local_file"})
    } else {
        download_object(&format!("{SOURCE}/metadata.csv"), metadata, retries)?
    };
    let metadata_hash = file_hash(metadata)?;
    let year_re = Regex::new(r"\b(1[0-8]\d\d|19[01]\d)\b").unwrap();
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .from_path(metadata)
        .map_err(|e| e.to_string())?;
    let mut rows = BTreeMap::new();
    for (i, row) in reader.records().enumerate() {
        let row = row.map_err(|e| e.to_string())?;
        if row.len() < 4 {
            return Err(format!(
                "metadata row {} has fewer than four columns",
                i + 1
            ));
        }
        let id = row[0].trim().to_owned();
        if id.is_empty()
            || !id.bytes().all(|b| b.is_ascii_digit())
            || row.iter().skip(1).take(3).any(|s| s.trim().is_empty())
        {
            return Err(format!("invalid metadata row {}", i + 1));
        }
        let year = year_re
            .captures(&row[2])
            .and_then(|c| c[1].parse::<u32>().ok());
        let record = json!({"id": id, "title": row[1].trim(), "source_date": row[2].trim(),
                            "reported_year": year, "source_url": row[3].trim()});
        let number: u64 = id
            .parse()
            .map_err(|_| "book identifier exceeds integer range")?;
        if rows.insert(number, record).is_some() {
            return Err(format!("duplicate metadata ID {id}"));
        }
    }
    let requested: BTreeSet<_> = ids.iter().cloned().collect();
    let selected: Vec<_> = rows
        .values()
        .filter(|r| requested.is_empty() || requested.contains(r["id"].as_str().unwrap_or("")))
        .take(limit.unwrap_or(usize::MAX))
        .cloned()
        .collect();
    if !requested.is_empty() && selected.len() != requested.len() {
        return Err("one or more IDs are absent from metadata".into());
    }
    let prior = if manifest_path.is_file() {
        Some(read_json(manifest_path)?)
    } else {
        None
    };
    if prior.as_ref().is_some_and(|p| {
        p["metadata"]["sha256"] != metadata_hash || p["source"] != "google-deepmind/pg19"
    }) {
        return Err("existing manifest belongs to a different metadata revision".into());
    }
    let prior_records = prior
        .as_ref()
        .and_then(|p| p["records"].as_object())
        .cloned()
        .unwrap_or_default();
    let mut manifest = json!({"schema_version":1, "source":"google-deepmind/pg19",
        "profile": if ids.is_empty() && limit.is_none() {"full-raw-ingestion"} else {"bounded-ingestion"},
        "metadata":{"path":metadata, "sha256":metadata_hash, "source_revision":metadata_source,
                     "listed_identifier_count":rows.len()},
        "configuration":{"workers":workers,"retries":retries,"ids":ids,"limit":limit,
                         "split_order":["train","validation","test"]},
        "software":{"ingester":"lexicon-atlas-corpus-ingestion", "version":env!("CARGO_PKG_VERSION")},
        "started_at":now(), "records":prior_records});
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .build()
        .map_err(|e| e.to_string())?;
    let (tx, rx) = mpsc::channel();
    let prior_records = manifest["records"].as_object().unwrap().clone();
    std::thread::scope(|scope| -> Result<(), String> {
        scope.spawn(|| {
            pool.install(|| {
                selected.par_iter().for_each_with(tx, |sender, row| {
                    let id = row["id"].as_str().unwrap();
                    let previous = prior_records.get(id);
                    let mut result = acquire(id, raw, retries, previous, refresh);
                    for field in ["title", "source_date", "reported_year", "source_url"] {
                        result[field] = row[field].clone();
                    }
                    result["id"] = json!(id);
                    result["observed_at"] = json!(now());
                    let _ = sender.send((id.to_owned(), result));
                })
            })
        });
        let mut completed = 0;
        for (id, record) in rx {
            manifest["records"][id] = record;
            completed += 1;
            if completed % 25 == 0 || completed == selected.len() {
                manifest["updated_at"] = json!(now());
                write_json(manifest_path, &manifest)?;
            }
        }
        Ok(())
    })?;
    let records = manifest["records"].as_object().unwrap();
    let mut statuses = BTreeMap::<String, usize>::new();
    let mut hashes = BTreeMap::<String, Vec<String>>::new();
    for row in rows.values() {
        let id = row["id"].as_str().unwrap();
        let record = records.get(id);
        let status = record
            .and_then(|r| r["status"].as_str())
            .unwrap_or("unknown");
        *statuses.entry(status.into()).or_default() += 1;
        if status == "downloaded"
            && let Some(h) = record.and_then(|r| r["sha256"].as_str())
        {
            hashes.entry(h.into()).or_default().push(id.into());
        }
    }
    let groups: Vec<_> = hashes
        .into_iter()
        .filter(|(_, ids)| ids.len() > 1)
        .map(|(h, mut ids)| {
            ids.sort_by_key(|s| s.parse::<u64>().unwrap_or(0));
            json!({"sha256":h,"book_ids":ids})
        })
        .collect();
    let downloaded = *statuses.get("downloaded").unwrap_or(&0);
    let failed = *statuses.get("failed").unwrap_or(&0);
    let checked = rows
        .values()
        .filter(|r| manifest["records"].get(r["id"].as_str().unwrap()).is_some())
        .count();
    manifest["summary"] = json!({"listed_identifier_count":rows.len(),"checked_identifier_count":checked,
        "downloaded_or_reused_count":downloaded,"not_found_in_any_split_count":statuses.get("not_found").copied().unwrap_or(0),
        "failed_count":failed,"all_metadata_ids_examined":checked==rows.len(),"complete":downloaded==rows.len(),
        "exact_duplicate_group_count":groups.len(),"exact_duplicate_book_count":groups.iter().map(|g| g["book_ids"].as_array().unwrap().len()).sum::<usize>(),
        "status_counts":statuses});
    manifest["exact_duplicate_groups"] = json!(groups);
    manifest["finished_at"] = json!(now());
    write_json(manifest_path, &manifest)?;
    Ok(manifest)
}

fn acquire(id: &str, raw: &Path, retries: usize, previous: Option<&Value>, refresh: bool) -> Value {
    if let Some(p) = previous
        && !refresh
        && p["status"] == "downloaded"
        && let Some(split) = p["split"]
            .as_str()
            .filter(|s| ["train", "validation", "test"].contains(s))
    {
        let path = raw.join(split).join(format!("{id}.txt"));
        if p["sha256"]
            .as_str()
            .is_some_and(|h| file_hash(&path).is_ok_and(|v| v == h))
        {
            let mut reused = p.clone();
            reused["download_status"] = json!("reused_local");
            return reused;
        }
    }
    for split in ["train", "validation", "test"] {
        let path = raw.join(split).join(format!("{id}.txt"));
        let url = format!("{SOURCE}/{split}/{id}.txt");
        let staged = PathBuf::from(format!("{}.refresh", path.display()));
        let destination = if refresh && path.is_file() {
            &staged
        } else {
            &path
        };
        match download_object(&url, destination, retries) {
            Ok(download) => {
                if destination == &staged {
                    let same = file_hash(&staged)
                        .ok()
                        .zip(file_hash(&path).ok())
                        .is_some_and(|(a, b)| a == b);
                    let _ = fs::remove_file(&staged);
                    if !same {
                        return json!({"status":"failed","split":split,"error":"upstream object differs; existing raw object preserved"});
                    }
                }
                let bytes = match fs::read(&path) {
                    Ok(b) => b,
                    Err(e) => return json!({"status":"failed","error":e.to_string()}),
                };
                if bytes.is_empty() || bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
                    return json!({"status":"failed","split":split,"error":"invalid UTF-8 source or empty text"});
                }
                return json!({"status":"downloaded","split":split,"relative_path":format!("{split}/{id}.txt"),
                    "sha256":hash(&bytes),"bytes":bytes.len(),"generation":download["generation"],
                    "etag":download["etag"],"download_status":download["status"]});
            }
            Err(e) if e.contains("HTTP 404:") => continue,
            Err(e) => return json!({"status":"failed","split":split,"error":e}),
        }
    }
    json!({"status":"not_found"})
}

#[derive(Clone, Debug)]
pub struct Book {
    pub id: String,
    pub title: String,
    pub year: u32,
    pub split: String,
    pub sha256: String,
    pub source_url: String,
    pub path: PathBuf,
    pub bytes: u64,
}
pub struct Selection {
    pub books: Vec<Book>,
    pub excluded: Vec<Value>,
    pub errors: Vec<Value>,
    pub metadata_hash: String,
    pub complete: bool,
    pub summary: Value,
    pub exact_groups: Vec<Value>,
    pub report_hash: Option<String>,
}

pub fn select(
    manifest: &Path,
    raw: &Path,
    allow_partial: bool,
    exact: bool,
    report: Option<&Path>,
    from: u32,
    to: u32,
) -> Result<Selection, String> {
    let input = read_json(manifest)?;
    let complete = input["summary"]["complete"] == true;
    if !complete && !allow_partial {
        return Err(
            "a complete ingestion manifest is required; use --allow-incomplete for partial data"
                .into(),
        );
    }
    let metadata_hash = input["metadata"]["sha256"]
        .as_str()
        .ok_or("missing metadata checksum")?
        .to_owned();
    let records = input["records"]
        .as_object()
        .ok_or("missing ingestion records")?;
    let mut books = Vec::new();
    let mut excluded = Vec::new();
    let mut errors = Vec::new();
    for (id, record) in records {
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
            return Err("invalid book ID in manifest".into());
        }
        let year = record["reported_year"]
            .as_u64()
            .filter(|y| *y >= 1400 && *y <= 1919);
        let split = record["split"]
            .as_str()
            .filter(|s| ["train", "validation", "test"].contains(s));
        if record["status"] != "downloaded" || year.is_none() {
            excluded.push(
                json!({"id":id,"reason":"source unavailable or date outside supported range"}),
            );
            continue;
        }
        let year = year.unwrap() as u32;
        if year < from || year > to {
            excluded.push(json!({"id":id,"reason":"outside configured year range"}));
            continue;
        }
        let Some(split) = split else {
            errors.push(json!({"id":id,"reason":"invalid split"}));
            continue;
        };
        let path = raw.join(split).join(format!("{id}.txt"));
        let expected = record["sha256"].as_str().unwrap_or("");
        match file_hash(&path) {
            Ok(h) if h == expected => {}
            _ => {
                errors.push(json!({"id":id,"reason":"source missing or checksum mismatch"}));
                continue;
            }
        }
        books.push(Book {
            id: id.clone(),
            title: record["title"].as_str().unwrap_or("").into(),
            year,
            split: split.into(),
            sha256: expected.into(),
            source_url: record["source_url"].as_str().unwrap_or("").into(),
            bytes: fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
            path,
        });
    }
    if !errors.is_empty() && !allow_partial {
        return Err(format!("{} source validation errors", errors.len()));
    }
    books.sort_by_key(|b| (b.year, b.id.parse::<u64>().unwrap_or(u64::MAX)));
    let mut by_hash = BTreeMap::<String, Vec<String>>::new();
    for book in &books {
        by_hash
            .entry(book.sha256.clone())
            .or_default()
            .push(book.id.clone());
    }
    let exact_groups: Vec<_> = by_hash
        .into_iter()
        .filter(|(_, g)| g.len() > 1)
        .map(|(h, g)| json!({"sha256":h,"book_ids":g}))
        .collect();
    if exact {
        let mut seen = BTreeMap::new();
        books.retain(|b| {
            if let Some(first) = seen.get(&b.sha256) {
                excluded.push(json!({"id":b.id,"reason":"exact byte-identical source duplicate","duplicate_of":first,"sha256":b.sha256})); false
            } else { seen.insert(b.sha256.clone(),b.id.clone()); true }
        });
    }
    let mut report_hash = None;
    if let Some(path) = report {
        let raw = fs::read(path).map_err(|e| e.to_string())?;
        let r: Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
        if r["schema_version"] != 1 || r["metadata_sha256"] != metadata_hash {
            return Err("duplicate report metadata mismatch".into());
        }
        let docs = r["documents"]
            .as_array()
            .ok_or("invalid duplicate report documents")?;
        let checks: BTreeMap<_, _> = docs
            .iter()
            .filter_map(|d| Some((d["id"].as_str()?, d["sha256"].as_str()?)))
            .collect();
        if books
            .iter()
            .any(|b| checks.get(b.id.as_str()).copied() != Some(b.sha256.as_str()))
        {
            return Err("duplicate report source checksum mismatch".into());
        }
        let matches = r["matches"]
            .as_array()
            .ok_or("invalid duplicate report matches")?;
        let suggestions = r["suggested_exclusions"]
            .as_array()
            .ok_or("invalid duplicate suggestions")?;
        let proposed: BTreeSet<_> = suggestions
            .iter()
            .filter_map(|s| s["book_id"].as_str())
            .collect();
        let eligible: BTreeSet<_> = books.iter().map(|b| b.id.as_str()).collect();
        let mut remove = BTreeSet::new();
        for s in suggestions {
            let id = s["book_id"].as_str().ok_or("invalid duplicate ID")?;
            let rep = s["representative_id"]
                .as_str()
                .ok_or("invalid representative ID")?;
            let verified = matches.iter().any(|m| {
                m["book_ids"].as_array().is_some_and(|p| {
                    p.len() == 2 && ((p[0] == id && p[1] == rep) || (p[0] == rep && p[1] == id))
                })
            });
            if id == rep || !verified {
                return Err("unverified duplicate suggestion".into());
            }
            if eligible.contains(id) && eligible.contains(rep) {
                if proposed.contains(rep) || !remove.insert(id.to_owned()) {
                    return Err(
                        "duplicate suggestions must point to retained representatives".into(),
                    );
                }
                excluded.push(json!({"id":id,"reason":"reviewed duplicate edition","duplicate_of":rep,"similarity":s["similarity"]}));
            }
        }
        books.retain(|b| !remove.contains(&b.id));
        report_hash = Some(hash(&raw));
    }
    if books.is_empty() {
        return Err("no verified date-eligible books".into());
    }
    Ok(Selection {
        books,
        excluded,
        errors,
        metadata_hash,
        complete,
        summary: input["summary"].clone(),
        exact_groups,
        report_hash,
    })
}
