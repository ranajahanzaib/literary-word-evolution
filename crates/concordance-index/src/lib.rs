//! Resumable sentence concordance builder.
use lexicon_atlas_corpus_ingestion::import::{self, Selection};
use lexicon_atlas_text_normalization::source::sentences;
use lexicon_atlas_tokenizer::tokenize;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::PathBuf, time::Duration};

pub struct Options {
    pub manifest: PathBuf,
    pub raw: PathBuf,
    pub output: PathBuf,
    pub checkpoint: PathBuf,
    pub allow_partial: bool,
    pub exact: bool,
    pub report: Option<PathBuf>,
    pub cache_mb: u32,
}

fn fingerprint(s: &Selection, exact: bool) -> String {
    let mut books: Vec<_> = s
        .books
        .iter()
        .map(|b| json!([b.id, b.year, b.split, b.sha256]))
        .collect();
    books.sort_by_key(|b| {
        b[0].as_str()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(u64::MAX)
    });
    import::hash(
        &serde_json::to_vec(&json!({"pipeline":"pg19-sentence-postings-sqlite-v1",
        "metadata":s.metadata_hash,"books":books,"exact":exact,"report":s.report_hash}))
        .unwrap(),
    )
}

pub fn build(o: Options) -> Result<Value, String> {
    if !(32..=4096).contains(&o.cache_mb) {
        return Err("invalid SQLite cache size".into());
    }
    let s = import::select(
        &o.manifest,
        &o.raw,
        o.allow_partial,
        o.exact,
        o.report.as_deref(),
        1400,
        1919,
    )?;
    let fp = fingerprint(&s, o.exact);
    let profile = if s.complete && s.errors.is_empty() {
        "full-corpus"
    } else {
        "partial-corpus"
    };
    let output = o.output.join(format!("{profile}-{fp}"));
    if output.exists() {
        let m = import::read_json(&output.join("manifest.json"))?;
        if m["dataset_fingerprint"] != fp || !output.join("concordance.sqlite").is_file() {
            return Err("existing concordance does not match".into());
        }
        return Ok(json!({"output":output,"reused":true,"summary":m["summary"]}));
    }
    fs::create_dir_all(&o.checkpoint).map_err(|e| e.to_string())?;
    let mut db =
        Connection::open(o.checkpoint.join(format!("{fp}.sqlite"))).map_err(|e| e.to_string())?;
    db.execute_batch(&format!("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE; PRAGMA foreign_keys=ON; PRAGMA cache_size=-{};
    CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS books(book_id TEXT PRIMARY KEY,title TEXT NOT NULL,year INTEGER NOT NULL,period TEXT NOT NULL,split TEXT NOT NULL,source_url TEXT NOT NULL,source_sha256 TEXT NOT NULL,passage_count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS passages(passage_pk INTEGER PRIMARY KEY,passage_id TEXT NOT NULL UNIQUE,book_id TEXT NOT NULL REFERENCES books(book_id),title TEXT NOT NULL,year INTEGER NOT NULL,period TEXT NOT NULL,split TEXT NOT NULL,source_url TEXT NOT NULL,text TEXT NOT NULL,original_start_byte INTEGER NOT NULL,original_end_byte INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS passages_period_year_book ON passages(period,year,book_id,passage_pk);
    CREATE TABLE IF NOT EXISTS postings(token TEXT NOT NULL,passage_pk INTEGER NOT NULL REFERENCES passages(passage_pk) ON DELETE CASCADE,positions_json TEXT NOT NULL,PRIMARY KEY(token,passage_pk)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS postings_passage ON postings(passage_pk,token);",o.cache_mb*1024)).map_err(|e| e.to_string())?;
    let stored: Option<String> = db
        .query_row(
            "SELECT value FROM metadata WHERE key='fingerprint'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if stored.as_ref().is_some_and(|v| v != &fp) {
        return Err("checkpoint fingerprint mismatch".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO metadata VALUES ('fingerprint',?),('schema_version','1')",
        [&fp],
    )
    .map_err(|e| e.to_string())?;
    for b in &s.books {
        let cached: Option<String> = db
            .query_row(
                "SELECT source_sha256 FROM books WHERE book_id=?",
                [&b.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if cached.as_deref() == Some(&b.sha256) {
            continue;
        }
        let source = fs::read_to_string(&b.path).map_err(|e| e.to_string())?;
        let period = format!("{}s", b.year / 100 * 100);
        let tx = db.transaction().map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM passages WHERE book_id=?", [&b.id])
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT OR REPLACE INTO books VALUES (?,?,?,?,?,?,?,0)",
            params![
                b.id,
                b.title,
                b.year,
                period,
                b.split,
                b.source_url,
                b.sha256
            ],
        )
        .map_err(|e| e.to_string())?;
        let mut count = 0;
        {
            let mut posting = tx
                .prepare("INSERT INTO postings VALUES (?,?,?)")
                .map_err(|e| e.to_string())?;
            for (text, start, end) in sentences(&source) {
                let tokens = tokenize(&text);
                if tokens.is_empty() {
                    continue;
                }
                let id = format!("pg19:{}:{start}-{end}", b.id);
                tx.execute("INSERT INTO passages(passage_id,book_id,title,year,period,split,source_url,text,original_start_byte,original_end_byte) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    params![id,b.id,b.title,b.year,period,b.split,b.source_url,text,start as i64,end as i64]).map_err(|e|e.to_string())?;
                let pk = tx.last_insert_rowid();
                let mut positions = BTreeMap::<String, Vec<usize>>::new();
                for (i, t) in tokens.into_iter().enumerate() {
                    positions.entry(t).or_default().push(i);
                }
                for (t, p) in positions {
                    posting
                        .execute(params![t, pk, serde_json::to_string(&p).unwrap()])
                        .map_err(|e| e.to_string())?;
                }
                count += 1;
            }
        }
        tx.execute(
            "UPDATE books SET passage_count=? WHERE book_id=?",
            params![count as i64, b.id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
    }
    let (books,passages,postings): (i64,i64,i64) = db.query_row("SELECT COUNT(*),COALESCE(SUM(passage_count),0),(SELECT COUNT(*) FROM postings) FROM books",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
    let mut periods = Vec::new();
    {
        let mut stmt = db.prepare("SELECT period,COUNT(*),SUM(passage_count) FROM books GROUP BY period ORDER BY period").map_err(|e|e.to_string())?;
        let rows = stmt.query_map([],|r|Ok(json!({"period":r.get::<_,String>(0)?,"books":r.get::<_,i64>(1)?,"passages":r.get::<_,i64>(2)?}))).map_err(|e|e.to_string())?;
        for row in rows {
            periods.push(row.map_err(|e| e.to_string())?);
        }
    }
    let temp = output.with_extension("part");
    if temp.exists() {
        return Err(format!("unfinished output exists: {}", temp.display()));
    }
    fs::create_dir_all(&temp).map_err(|e| e.to_string())?;
    let mut dest = Connection::open(temp.join("concordance.sqlite")).map_err(|e| e.to_string())?;
    {
        let backup = rusqlite::backup::Backup::new(&db, &mut dest).map_err(|e| e.to_string())?;
        backup
            .run_to_completion(1000, Duration::from_millis(5), None)
            .map_err(|e| e.to_string())?;
    }
    dest.execute_batch("ANALYZE; PRAGMA optimize;")
        .map_err(|e| e.to_string())?;
    drop(dest);
    let complete = profile == "full-corpus";
    let summary = json!({"metadata_identifier_count":s.summary["listed_identifier_count"],
        "eligible_book_count":books,"passage_count":passages,"posting_count":postings,
        "exact_duplicate_group_count":s.exact_groups.len(),"exact_duplicate_book_count":s.exact_groups.iter().map(|g|g["book_ids"].as_array().unwrap().len()).sum::<usize>(),
        "excluded_exact_duplicate_count":s.excluded.iter().filter(|e|e["reason"]=="exact byte-identical source duplicate").count(),
        "excluded_record_count":s.excluded.len(),"error_count":s.errors.len()});
    let manifest = json!({"schema_version":1,"dataset":"PG-19","profile":profile,"complete":complete,
        "dataset_fingerprint":fp,"metadata_sha256":s.metadata_hash,"pipeline":"pg19-sentence-postings-sqlite-v1",
        "generated_at":import::now(),"configuration":{"tokenizer":"pg19-gutenberg-cleaning+rust-nfc-casefold-tokenizer-v1","sqlite_cache_mb":o.cache_mb,"duplicate_report_sha256":s.report_hash,"exclude_exact_duplicates":o.exact},
        "summary":summary,"periods":periods,"exact_duplicate_groups":s.exact_groups,"excluded_records":s.excluded,"errors":s.errors,
        "database":{"path":"concordance.sqlite","tables":{"passages":["passage_id","book_id","title","year","period","split","source_url","text","original_start_byte","original_end_byte"],"postings":["token","passage_pk","positions_json"]}},
        "limitations":["Serving requires checksum-verified source texts."]});
    import::write_json(&temp.join("manifest.json"), &manifest)?;
    fs::rename(&temp, &output).map_err(|e| e.to_string())?;
    Ok(json!({"output":output,"summary":summary,"profile":profile,"complete":complete}))
}
