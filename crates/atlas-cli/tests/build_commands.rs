use lexicon_atlas_corpus_ingestion::import::hash;
use parquet::file::reader::{FileReader, SerializedFileReader};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::{SystemTime, UNIX_EPOCH},
};

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_lexicon"))
        .args(args)
        .output()
        .unwrap()
}
fn success(args: &[&str]) -> Value {
    let out = run(args);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap()
}
fn strpath(path: &Path) -> &str {
    path.to_str().unwrap()
}

#[test]
fn native_builds_publish_readable_artifacts_and_resume() {
    let root = std::env::temp_dir().join(format!(
        "lexicon-build-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let _fixture = Fixture(root.clone());
    fs::create_dir_all(root.join("raw/train")).unwrap();
    let metadata = root.join("metadata.csv");
    fs::write(
        &metadata,
        "1,First,1850,https://example.org/1\n2,Second,1860,https://example.org/2\n",
    )
    .unwrap();
    let mut records = serde_json::Map::new();
    for id in ["1", "2"] {
        let text = format!(
            "*** START OF THE PROJECT GUTENBERG EBOOK ***\r\nCafé love blooms. Love bright flowers!\r\n*** END OF THE PROJECT GUTENBERG EBOOK ***\r\n{id}"
        );
        fs::write(root.join(format!("raw/train/{id}.txt")), &text).unwrap();
        records.insert(
            id.into(),
            json!({"id":id,"status":"downloaded","split":"train","sha256":hash(text.as_bytes()),
            "title":format!("Book {id}"),"reported_year":if id=="1" {1850} else {1860},
            "source_url":format!("https://example.org/{id}")}),
        );
    }
    let manifest = root.join("ingestion.json");
    fs::write(
        &manifest,
        serde_json::to_vec(&json!({"source":"google-deepmind/pg19",
        "metadata":{"sha256":hash(&fs::read(&metadata).unwrap())},"records":records,
        "summary":{"complete":true,"listed_identifier_count":2,"checked_identifier_count":2}}))
        .unwrap(),
    )
    .unwrap();
    let raw = root.join("raw");
    let imported = success(&[
        "corpus",
        "import",
        "--metadata",
        strpath(&metadata),
        "--raw-dir",
        strpath(&raw),
        "--manifest",
        strpath(&manifest),
        "--ids",
        "1",
        "2",
    ]);
    assert_eq!(imported["downloaded_or_reused_count"], 2);
    let stats = root.join("stats");
    let checkpoint = root.join("checkpoints");
    let args = [
        "statistics",
        "build",
        "--ingestion-manifest",
        strpath(&manifest),
        "--raw-dir",
        strpath(&raw),
        "--output-root",
        strpath(&stats),
        "--checkpoint-root",
        strpath(&checkpoint),
        "--period-width-years",
        "10",
    ];
    let result = success(&args);
    let artifact = PathBuf::from(result["output"].as_str().unwrap());
    let manifest_data: Value =
        serde_json::from_slice(&fs::read(artifact.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest_data["summary"]["eligible_book_count"], 2);
    assert_eq!(manifest_data["periods"].as_array().unwrap().len(), 2);
    let book_file = SerializedFileReader::new(
        fs::File::open(artifact.join("books/part-00000.parquet")).unwrap(),
    )
    .unwrap();
    assert_eq!(book_file.metadata().file_metadata().num_rows(), 2);
    let frequency_file = SerializedFileReader::new(
        fs::File::open(artifact.join("frequencies/1850s/part-00000.parquet")).unwrap(),
    )
    .unwrap();
    assert!(frequency_file.metadata().file_metadata().num_rows() > 0);
    assert_eq!(success(&args)["reused"], true);
    let index = root.join("index");
    let index_args = [
        "index",
        "build",
        "--ingestion-manifest",
        strpath(&manifest),
        "--raw-dir",
        strpath(&raw),
        "--output-root",
        strpath(&index),
        "--checkpoint-root",
        strpath(&checkpoint),
    ];
    let result = success(&index_args);
    let index_path = PathBuf::from(result["output"].as_str().unwrap());
    let db = Connection::open(index_path.join("concordance.sqlite")).unwrap();
    let (id,text,start,end): (String,String,i64,i64) = db.query_row(
        "SELECT passage_id,text,original_start_byte,original_end_byte FROM passages WHERE book_id='1' ORDER BY passage_pk LIMIT 1",[],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
    assert_eq!(id, format!("pg19:1:{start}-{end}"));
    assert_eq!(
        &fs::read_to_string(raw.join("train/1.txt")).unwrap()[start as usize..end as usize],
        text
    );
    assert_eq!(success(&index_args)["reused"], true);
    let collocations = root.join("collocations.sqlite");
    success(&[
        "collocations",
        "build",
        "--ingestion-manifest",
        strpath(&manifest),
        "--raw-dir",
        strpath(&raw),
        "--output",
        strpath(&collocations),
    ]);
    let db = Connection::open(collocations).unwrap();
    let n: i64 = db.query_row("SELECT books FROM associations WHERE target='love' AND context='blooms' AND period='1800s'",[],|r|r.get(0)).unwrap();
    assert_eq!(n, 2);
    let mut incomplete: Value = serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();
    incomplete["summary"]["complete"] = json!(false);
    fs::write(&manifest, serde_json::to_vec(&incomplete).unwrap()).unwrap();
    assert!(!run(&args).status.success());
    fs::write(raw.join("train/1.txt"), "corrupt").unwrap();
    incomplete["summary"]["complete"] = json!(true);
    fs::write(&manifest, serde_json::to_vec(&incomplete).unwrap()).unwrap();
    assert!(!run(&index_args).status.success());
}
