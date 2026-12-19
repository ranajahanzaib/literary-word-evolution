use lexicon_atlas_corpus_ingestion::import::{self, Selection};
use lexicon_atlas_text_normalization::source::clean_body;
use lexicon_atlas_tokenizer::count_documents;
use parquet::column::writer::ColumnWriter;
use parquet::data_type::ByteArray;
use parquet::file::properties::WriterProperties;
use parquet::file::writer::SerializedFileWriter;
use parquet::schema::parser::parse_message_type;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const TOKEN_PIPELINE: &str = "pg19-gutenberg-cleaning+rust-nfc-casefold-tokenizer-v1";
pub fn period(year: u32, width: u32) -> Result<String, String> {
    if ![1, 10, 25, 50, 100].contains(&width) {
        return Err("unsupported period width".into());
    }
    let start = year / width * width;
    Ok(match width {
        1 => start.to_string(),
        10 | 100 => format!("{start}s"),
        _ => format!("{start}-{}", start + width - 1),
    })
}
#[derive(Clone)]
pub struct Options {
    pub manifest: PathBuf,
    pub raw: PathBuf,
    pub output: PathBuf,
    pub checkpoint: PathBuf,
    pub allow_partial: bool,
    pub exact: bool,
    pub report: Option<PathBuf>,
    pub width: u32,
    pub from: u32,
    pub to: u32,
    pub cache_mb: u32,
    pub batch: usize,
}

fn fingerprint(selection: &Selection, opts: &Options) -> String {
    let mut books: Vec<_> = selection
        .books
        .iter()
        .map(|b| json!([b.id, b.year, b.split, b.sha256]))
        .collect();
    books.sort_by_key(|b| {
        b[0].as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(u64::MAX)
    });
    import::hash(
        &serde_json::to_vec(&json!({"pipeline":"pg19-rust-statistics-v1",
        "metadata":selection.metadata_hash,"books":books,"width":opts.width,"from":opts.from,
        "to":opts.to,"exact":opts.exact,"report":selection.report_hash}))
        .unwrap(),
    )
}

#[derive(Clone)]
enum Cell {
    Text(String),
    Number(i64),
}

fn write_part(path: &Path, schema: &str, rows: &[Vec<Cell>]) -> Result<(), String> {
    let schema = Arc::new(parse_message_type(schema).map_err(|e| e.to_string())?);
    let file = fs::File::create(path).map_err(|e| e.to_string())?;
    let mut writer =
        SerializedFileWriter::new(file, schema, Arc::new(WriterProperties::builder().build()))
            .map_err(|e| e.to_string())?;
    let mut group = writer.next_row_group().map_err(|e| e.to_string())?;
    let columns = rows.first().map_or(0, Vec::len);
    for index in 0..columns {
        let mut column = group
            .next_column()
            .map_err(|e| e.to_string())?
            .ok_or("missing parquet column")?;
        match column.untyped() {
            ColumnWriter::ByteArrayColumnWriter(w) => {
                let values: Result<Vec<_>, _> = rows
                    .iter()
                    .map(|r| match &r[index] {
                        Cell::Text(s) => Ok(ByteArray::from(s.as_str())),
                        _ => Err("parquet type mismatch"),
                    })
                    .collect();
                w.write_batch(&values?, None, None)
                    .map_err(|e| e.to_string())?;
            }
            ColumnWriter::Int64ColumnWriter(w) => {
                let values: Result<Vec<_>, _> = rows
                    .iter()
                    .map(|r| match r[index] {
                        Cell::Number(n) => Ok(n),
                        _ => Err("parquet type mismatch"),
                    })
                    .collect();
                w.write_batch(&values?, None, None)
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err("unsupported parquet column".into()),
        }
        column.close().map_err(|e| e.to_string())?;
    }
    group.close().map_err(|e| e.to_string())?;
    writer.close().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn build(opts: Options) -> Result<Value, String> {
    period(1400, opts.width)?;
    if opts.from < 1400
        || opts.to > 1919
        || opts.from > opts.to
        || !(32..=4096).contains(&opts.cache_mb)
        || !(1..=128).contains(&opts.batch)
    {
        return Err("invalid statistics configuration".into());
    }
    let selection = import::select(
        &opts.manifest,
        &opts.raw,
        opts.allow_partial,
        opts.exact,
        opts.report.as_deref(),
        opts.from,
        opts.to,
    )?;
    let fp = fingerprint(&selection, &opts);
    let output = opts.output.join(format!(
        "{}-{fp}",
        if selection.complete && selection.errors.is_empty() {
            "full-corpus"
        } else {
            "partial-corpus"
        }
    ));
    if output.exists() {
        let existing = import::read_json(&output.join("manifest.json"))?;
        if existing["dataset_fingerprint"] != fp {
            return Err("existing statistics fingerprint mismatch".into());
        }
        return Ok(json!({"output":output,"reused":true,"summary":existing["summary"]}));
    }
    fs::create_dir_all(&opts.checkpoint).map_err(|e| e.to_string())?;
    let checkpoint = opts.checkpoint.join(format!("{fp}.sqlite"));
    let mut db = Connection::open(&checkpoint).map_err(|e| e.to_string())?;
    db.execute_batch(&format!("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE; PRAGMA cache_size=-{};
      CREATE TABLE IF NOT EXISTS run_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS books(book_id TEXT PRIMARY KEY,title TEXT NOT NULL,reported_year INTEGER NOT NULL,period TEXT NOT NULL,split TEXT NOT NULL,source_sha256 TEXT NOT NULL,token_count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS document_counts(book_id TEXT NOT NULL,period TEXT NOT NULL,term TEXT NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(book_id,term));
      CREATE INDEX IF NOT EXISTS document_counts_period_term ON document_counts(period,term,book_id);", opts.cache_mb*1024)).map_err(|e| e.to_string())?;
    let stored: Option<String> = db
        .query_row(
            "SELECT value FROM run_metadata WHERE key='fingerprint'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let schema: Option<String> = db
        .query_row(
            "SELECT value FROM run_metadata WHERE key='schema_version'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if stored.as_ref().is_some_and(|v| v != &fp) || schema.as_ref().is_some_and(|v| v != "2") {
        return Err("statistics checkpoint provenance mismatch".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO run_metadata VALUES ('fingerprint',?),('schema_version','2')",
        [&fp],
    )
    .map_err(|e| e.to_string())?;
    for chunk in selection.books.chunks(opts.batch) {
        let mut pending = Vec::new();
        let mut documents = Vec::new();
        for book in chunk {
            let cached: Option<String> = db
                .query_row(
                    "SELECT source_sha256 FROM books WHERE book_id=?",
                    [&book.id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if cached.as_deref() == Some(&book.sha256) {
                continue;
            }
            let text = fs::read_to_string(&book.path)
                .map_err(|e| format!("{}: {e}", book.path.display()))?;
            if text.contains('\0') {
                return Err(format!("book {} contains NUL bytes", book.id));
            }
            documents.push(clean_body(&text).to_owned());
            pending.push(book);
        }
        let counts = count_documents(&documents);
        let tx = db.transaction().map_err(|e| e.to_string())?;
        for (book, counts) in pending.into_iter().zip(counts) {
            let total: u64 = counts.values().sum();
            let p = period(book.year, opts.width)?;
            tx.execute("DELETE FROM document_counts WHERE book_id=?", [&book.id])
                .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT OR REPLACE INTO books VALUES (?,?,?,?,?,?,?)",
                params![
                    book.id,
                    book.title,
                    book.year,
                    p,
                    book.split,
                    book.sha256,
                    total as i64
                ],
            )
            .map_err(|e| e.to_string())?;
            let mut insert = tx
                .prepare("INSERT INTO document_counts VALUES (?,?,?,?)")
                .map_err(|e| e.to_string())?;
            for (word, count) in counts {
                insert
                    .execute(params![book.id, p, word, count as i64])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    let profile = if selection.complete && selection.errors.is_empty() {
        "full-corpus"
    } else {
        "partial-corpus"
    };
    let temporary = output.with_extension("part");
    if temporary.exists() {
        return Err(format!("unfinished output exists: {}", temporary.display()));
    }
    fs::create_dir_all(temporary.join("books")).map_err(|e| e.to_string())?;
    let book_schema = "message books { REQUIRED BINARY book_id (UTF8); REQUIRED BINARY title (UTF8); REQUIRED INT64 reported_year; REQUIRED BINARY period (UTF8); REQUIRED BINARY split (UTF8); REQUIRED BINARY source_sha256 (UTF8); REQUIRED INT64 token_count; }";
    let freq_schema = "message frequencies { REQUIRED BINARY period (UTF8); REQUIRED BINARY term (UTF8); REQUIRED INT64 count; REQUIRED INT64 books_containing; }";
    let mut book_parts = Vec::new();
    let mut rows = Vec::new();
    let mut statement = db.prepare("SELECT book_id,title,reported_year,period,split,source_sha256,token_count FROM books ORDER BY reported_year,CAST(book_id AS INTEGER)").map_err(|e| e.to_string())?;
    let mut cursor = statement.query([]).map_err(|e| e.to_string())?;
    let mut total_tokens = 0_i64;
    while let Some(r) = cursor.next().map_err(|e| e.to_string())? {
        let count: i64 = r.get(6).map_err(|e| e.to_string())?;
        total_tokens += count;
        rows.push(vec![
            Cell::Text(r.get(0).map_err(|e| e.to_string())?),
            Cell::Text(r.get(1).map_err(|e| e.to_string())?),
            Cell::Number(r.get(2).map_err(|e| e.to_string())?),
            Cell::Text(r.get(3).map_err(|e| e.to_string())?),
            Cell::Text(r.get(4).map_err(|e| e.to_string())?),
            Cell::Text(r.get(5).map_err(|e| e.to_string())?),
            Cell::Number(count),
        ]);
        if rows.len() == 5000 {
            let name = format!("part-{:05}.parquet", book_parts.len());
            write_part(&temporary.join("books").join(&name), book_schema, &rows)?;
            book_parts.push(name);
            rows.clear();
        }
    }
    if !rows.is_empty() {
        let name = format!("part-{:05}.parquet", book_parts.len());
        write_part(&temporary.join("books").join(&name), book_schema, &rows)?;
        book_parts.push(name);
        rows.clear();
    }
    drop(cursor);
    drop(statement);
    let mut period_rows = Vec::new();
    {
        let mut stmt = db.prepare("SELECT period,COUNT(*),SUM(token_count) FROM books GROUP BY period ORDER BY period").map_err(|e| e.to_string())?;
        let mut cursor = stmt.query([]).map_err(|e| e.to_string())?;
        while let Some(r) = cursor.next().map_err(|e| e.to_string())? {
            period_rows.push((
                r.get::<_, String>(0).map_err(|e| e.to_string())?,
                r.get::<_, i64>(1).map_err(|e| e.to_string())?,
                r.get::<_, i64>(2).map_err(|e| e.to_string())?,
            ));
        }
    }
    let mut periods = Vec::new();
    let mut term_total = 0usize;
    for (p, books, tokens) in period_rows {
        let dir = temporary.join("frequencies").join(&p);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut stmt = db.prepare("SELECT term,SUM(count),COUNT(*) FROM document_counts WHERE period=? GROUP BY term ORDER BY term").map_err(|e| e.to_string())?;
        let mut cursor = stmt.query([&p]).map_err(|e| e.to_string())?;
        let mut parts = Vec::new();
        let mut terms = 0usize;
        let mut sum = 0i64;
        while let Some(r) = cursor.next().map_err(|e| e.to_string())? {
            let count: i64 = r.get(1).map_err(|e| e.to_string())?;
            sum += count;
            rows.push(vec![
                Cell::Text(p.clone()),
                Cell::Text(r.get(0).map_err(|e| e.to_string())?),
                Cell::Number(count),
                Cell::Number(r.get(2).map_err(|e| e.to_string())?),
            ]);
            terms += 1;
            if rows.len() == 100000 {
                let name = format!("part-{:05}.parquet", parts.len());
                write_part(&dir.join(&name), freq_schema, &rows)?;
                parts.push(name);
                rows.clear();
            }
        }
        if !rows.is_empty() {
            let name = format!("part-{:05}.parquet", parts.len());
            write_part(&dir.join(&name), freq_schema, &rows)?;
            parts.push(name);
            rows.clear();
        }
        if sum != tokens {
            return Err(format!("frequency denominator mismatch in {p}"));
        }
        term_total += terms;
        periods.push(json!({"period":p,"books":books,"tokens":tokens,"term_rows":terms,"parquet_parts":parts}));
    }
    let n = selection.books.len();
    let complete = profile == "full-corpus";
    let manifest = json!({"schema_version":2,"dataset":"PG-19","profile":profile,"complete":complete,
        "dataset_fingerprint":fp,"source":"google-deepmind/pg19","metadata_sha256":selection.metadata_hash,
        "generated_at":import::now(),"configuration":{"token_count_pipeline":TOKEN_PIPELINE,
        "statistics_pipeline":"pg19-rust-statistics-v1","exclude_exact_duplicates":opts.exact,
        "duplicate_report_sha256":selection.report_hash,"period_width_years":opts.width,
        "analysis_year_range":{"from":opts.from,"to":opts.to},"sqlite_cache_mb":opts.cache_mb,"batch_books":opts.batch},
        "software":{"builder":"lexicon-atlas-lexical-statistics","version":env!("CARGO_PKG_VERSION")},
        "summary":{"metadata_identifier_count":selection.summary["listed_identifier_count"],
        "ingestion_checked_identifier_count":selection.summary["checked_identifier_count"],"imported_book_count":n,
        "eligible_book_count":n,"eligible_token_count":total_tokens,"excluded_record_count":selection.excluded.len(),
        "source_bytes":selection.books.iter().map(|b| b.bytes).sum::<u64>(),
        "observed_year_min":selection.books.iter().map(|b| b.year).min(),"observed_year_max":selection.books.iter().map(|b| b.year).max(),
        "exact_duplicate_group_count":selection.exact_groups.len(),"exact_duplicate_book_count":selection.exact_groups.iter().map(|g| g["book_ids"].as_array().unwrap().len()).sum::<usize>(),
        "excluded_exact_duplicate_count":selection.excluded.iter().filter(|e| e["reason"]=="exact byte-identical source duplicate").count(),
        "error_count":selection.errors.len(),"unique_period_term_count":term_total},
        "exact_duplicate_groups":selection.exact_groups,"periods":periods,"excluded_records":selection.excluded,
        "errors":selection.errors,"checkpoint":checkpoint,"tables":{"books":{"path":"books/*.parquet","parts":book_parts},
        "frequencies":"frequencies/{period}/*.parquet","frequency_columns":["period","term","count","books_containing"]},
        "limitations":["Unigram counts only. Partial profiles have incomplete source coverage."]});
    import::write_json(&temporary.join("manifest.json"), &manifest)?;
    fs::rename(&temporary, &output).map_err(|e| e.to_string())?;
    Ok(json!({"output":output,"summary":manifest["summary"],"profile":profile,"complete":complete}))
}
use rusqlite::OptionalExtension;
