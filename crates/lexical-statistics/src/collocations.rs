//! Build the all-target sentence-window association index.
use lexicon_atlas_corpus_ingestion::import;
use lexicon_atlas_text_normalization::source::sentences;
use lexicon_atlas_tokenizer::tokenize;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
};

const STOP: &str = "a an and are as at be been but by for from had has have he her hers him his i in is it its me my of on or our she that the their them there they this to was we were what when where which who will with you your shall would could should";

pub struct Options {
    pub manifest: PathBuf,
    pub raw: PathBuf,
    pub output: PathBuf,
    pub window: usize,
    pub allow_partial: bool,
    pub include_stopwords: bool,
}
pub fn build(o: Options) -> Result<Value, String> {
    if !(1..=20).contains(&o.window) {
        return Err("window must be between 1 and 20".into());
    }
    let s = import::select(
        &o.manifest,
        &o.raw,
        o.allow_partial,
        false,
        None,
        1400,
        1919,
    )?;
    let books: Vec<_> = s
        .books
        .iter()
        .map(|b| json!([b.id, b.sha256, b.year, b.split]))
        .collect();
    let profile = if s.complete && s.errors.is_empty() {
        "full-corpus"
    } else {
        "partial-corpus"
    };
    let mut config = json!({"schema_version":"1","window":o.window.to_string(),
        "include_stopwords":o.include_stopwords.to_string(),"tokenizer":"pg19-gutenberg-cleaning+rust-nfc-casefold-tokenizer-v1",
        "metadata_sha256":s.metadata_hash,"profile":profile});
    let fp = import::hash(&serde_json::to_vec(&json!([config, books])).unwrap());
    config["fingerprint"] = json!(fp);
    if let Some(parent) = o.output.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let temp = PathBuf::from(format!("{}.part", o.output.display()));
    if temp.exists() {
        return Err(format!("unfinished output exists: {}", temp.display()));
    }
    let result = (|| -> Result<(), String> {
        let mut db = Connection::open(&temp).map_err(|e| e.to_string())?;
        db.execute_batch("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE periods(period TEXT PRIMARY KEY,sentences INTEGER NOT NULL);
        CREATE TABLE vocabulary(period TEXT NOT NULL,word TEXT NOT NULL,sentences INTEGER NOT NULL,PRIMARY KEY(period,word)) WITHOUT ROWID;
        CREATE INDEX vocabulary_word ON vocabulary(word);
        CREATE TABLE associations(period TEXT NOT NULL,target TEXT NOT NULL,context TEXT NOT NULL,sentences INTEGER NOT NULL,left_pairs INTEGER NOT NULL,right_pairs INTEGER NOT NULL,books INTEGER NOT NULL,evidence TEXT NOT NULL,PRIMARY KEY(period,target,context)) WITHOUT ROWID;
        CREATE INDEX associations_target ON associations(target,period);").map_err(|e|e.to_string())?;
        for (k, v) in config.as_object().unwrap() {
            db.execute(
                "INSERT INTO metadata VALUES (?,?)",
                params![k, v.as_str().unwrap()],
            )
            .map_err(|e| e.to_string())?;
        }
        let stop: BTreeSet<_> = STOP.split_whitespace().collect();
        for b in &s.books {
            let text = fs::read_to_string(&b.path).map_err(|e| e.to_string())?;
            let mut frequencies = BTreeMap::<String, i64>::new();
            let mut pairs = BTreeMap::<(String, String), (i64, i64, i64, String)>::new();
            let mut total = 0i64;
            for (sentence, start, end) in sentences(&text) {
                let tokens = tokenize(&sentence);
                if tokens.is_empty() {
                    continue;
                }
                total += 1;
                for word in tokens.iter().collect::<BTreeSet<_>>() {
                    *frequencies.entry(word.clone()).or_default() += 1;
                }
                let mut seen = BTreeMap::<(String, String), (i64, i64)>::new();
                for (i, target) in tokens.iter().enumerate() {
                    for (j, context) in tokens
                        .iter()
                        .enumerate()
                        .take((i + o.window + 1).min(tokens.len()))
                        .skip(i.saturating_sub(o.window))
                    {
                        if j == i
                            || context == target
                            || (!o.include_stopwords && stop.contains(context.as_str()))
                        {
                            continue;
                        }
                        let counts = seen.entry((target.clone(), context.clone())).or_default();
                        if j < i {
                            counts.0 += 1;
                        } else {
                            counts.1 += 1;
                        }
                    }
                }
                for (key, (left, right)) in seen {
                    let entry = pairs.entry(key).or_insert_with(|| {
                        (
                            0,
                            0,
                            0,
                            json!({"book_id":b.id,"title":b.title,"year":b.year,
                        "text":sentence,"original_start_byte":start,"original_end_byte":end,
                        "passage_id":format!("pg19:{}:{start}-{end}",b.id)})
                            .to_string(),
                        )
                    });
                    entry.0 += 1;
                    entry.1 += left;
                    entry.2 += right;
                }
            }
            let p = format!("{}s", b.year / 100 * 100);
            let tx = db.transaction().map_err(|e| e.to_string())?;
            tx.execute("INSERT INTO periods VALUES (?,?) ON CONFLICT(period) DO UPDATE SET sentences=sentences+excluded.sentences",params![p,total]).map_err(|e|e.to_string())?;
            {
                let mut vocab = tx.prepare("INSERT INTO vocabulary VALUES (?,?,?) ON CONFLICT(period,word) DO UPDATE SET sentences=sentences+excluded.sentences").map_err(|e|e.to_string())?;
                for (word, n) in frequencies {
                    vocab
                        .execute(params![p, word, n])
                        .map_err(|e| e.to_string())?;
                }
                let mut assoc = tx.prepare("INSERT INTO associations VALUES (?,?,?,?,?,?,1,?) ON CONFLICT(period,target,context) DO UPDATE SET sentences=sentences+excluded.sentences,left_pairs=left_pairs+excluded.left_pairs,right_pairs=right_pairs+excluded.right_pairs,books=books+1").map_err(|e|e.to_string())?;
                for ((target, context), (n, l, r, e)) in pairs {
                    assoc
                        .execute(params![p, target, context, n, l, r, e])
                        .map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        for (key, n) in [
            ("book_count", s.books.len()),
            ("excluded_count", s.excluded.len()),
        ] {
            db.execute(
                "INSERT INTO metadata VALUES (?,?)",
                params![key, n.to_string()],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&temp);
        return Err(e);
    }
    fs::rename(&temp, &o.output).map_err(|e| e.to_string())?;
    config["book_count"] = json!(s.books.len());
    config["excluded_count"] = json!(s.excluded.len());
    config["output"] = json!(o.output);
    Ok(config)
}
