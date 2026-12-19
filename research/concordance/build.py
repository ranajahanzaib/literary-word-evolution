#!/usr/bin/env python3
"""Build a resumable, disk-backed PG-19 sentence concordance index."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from build_starter import TOKEN_COUNT_PIPELINE, tokenize  # noqa: E402
from source_text import source_sentences  # noqa: E402
from duplicate_exclusions import apply_report  # noqa: E402

SCHEMA_VERSION = 1
PIPELINE_VERSION = "pg19-sentence-postings-sqlite-v1"
DEFAULT_RAW = ROOT / "data/raw/pg19"
DEFAULT_MANIFEST = ROOT / "data/manifests/pg19-full-ingestion.json"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def fingerprint(metadata_sha256: str, books: list[dict], exclude_duplicates: bool) -> str:
    payload = {
        "source": "google-deepmind/pg19", "metadata_sha256": metadata_sha256,
        "pipeline": PIPELINE_VERSION, "tokenizer": TOKEN_COUNT_PIPELINE,
        "schema_version": SCHEMA_VERSION, "exclude_exact_duplicates": exclude_duplicates,
        "books": [{key: book[key] for key in ("id", "reported_year", "split", "sha256")}
                  for book in sorted(books, key=lambda item: int(item["id"]))],
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


def connect(path: Path, dataset_fingerprint: str, cache_mb: int) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")
    db.execute("PRAGMA temp_store=FILE")
    db.execute(f"PRAGMA cache_size=-{cache_mb * 1024}")
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS books (
            book_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            year INTEGER NOT NULL,
            period TEXT NOT NULL,
            split TEXT NOT NULL,
            source_url TEXT NOT NULL,
            source_sha256 TEXT NOT NULL,
            passage_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS passages (
            passage_pk INTEGER PRIMARY KEY,
            passage_id TEXT NOT NULL UNIQUE,
            book_id TEXT NOT NULL REFERENCES books(book_id),
            title TEXT NOT NULL,
            year INTEGER NOT NULL,
            period TEXT NOT NULL,
            split TEXT NOT NULL,
            source_url TEXT NOT NULL,
            text TEXT NOT NULL,
            original_start_byte INTEGER NOT NULL,
            original_end_byte INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS passages_period_year_book
            ON passages(period, year, book_id, passage_pk);
        CREATE TABLE IF NOT EXISTS postings (
            token TEXT NOT NULL,
            passage_pk INTEGER NOT NULL REFERENCES passages(passage_pk) ON DELETE CASCADE,
            positions_json TEXT NOT NULL,
            PRIMARY KEY(token, passage_pk)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS postings_passage ON postings(passage_pk, token);
    """)
    stored_fingerprint = db.execute("SELECT value FROM metadata WHERE key='fingerprint'").fetchone()
    schema = db.execute("SELECT value FROM metadata WHERE key='schema_version'").fetchone()
    if stored_fingerprint and stored_fingerprint[0] != dataset_fingerprint:
        db.close()
        raise ValueError("concordance checkpoint fingerprint differs from the source manifest")
    if schema and schema[0] != str(SCHEMA_VERSION):
        db.close()
        raise ValueError("concordance checkpoint schema version is incompatible")
    db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES ('fingerprint',?)", (dataset_fingerprint,))
    db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES ('schema_version',?)", (str(SCHEMA_VERSION),))
    db.commit()
    return db


def add_book(db: sqlite3.Connection, book: dict) -> int:
    old = db.execute("SELECT source_sha256 FROM books WHERE book_id=?", (book["id"],)).fetchone()
    if old and old[0] == book["sha256"]:
        return 0
    source_text = book["path"].read_bytes().decode("utf-8")
    passage_count = 0
    with db:
        if old:
            db.execute("DELETE FROM postings WHERE passage_pk IN (SELECT passage_pk FROM passages WHERE book_id=?)",
                       (book["id"],))
            db.execute("DELETE FROM passages WHERE book_id=?", (book["id"],))
            db.execute("DELETE FROM books WHERE book_id=?", (book["id"],))
        db.execute("""INSERT INTO books(book_id,title,year,period,split,source_url,source_sha256,passage_count)
            VALUES (?,?,?,?,?,?,?,0)""",
            (book["id"], book.get("title", ""), book["reported_year"], book["period"],
             book["split"], book.get("source_url", ""), book["sha256"]))
        for sentence, start_byte, end_byte in source_sentences(source_text):
            tokens = tokenize(sentence)
            if not tokens:
                continue
            cursor = db.execute("""INSERT INTO passages
                (passage_id,book_id,title,year,period,split,source_url,text,original_start_byte,original_end_byte)
                VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (f"pg19:{book['id']}:{start_byte}-{end_byte}", book["id"], book.get("title", ""),
                 book["reported_year"], book["period"], book["split"], book.get("source_url", ""),
                 sentence, start_byte, end_byte))
            passage_pk = cursor.lastrowid
            positions: dict[str, list[int]] = {}
            for index, token in enumerate(tokens):
                positions.setdefault(token, []).append(index)
            db.executemany("INSERT INTO postings(token,passage_pk,positions_json) VALUES (?,?,?)",
                           ((token, passage_pk, json.dumps(indices, separators=(",", ":")))
                            for token, indices in positions.items()))
            passage_count += 1
        db.execute("UPDATE books SET passage_count=? WHERE book_id=?", (passage_count, book["id"]))
    return passage_count


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW)
    parser.add_argument("--ingestion-manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--output-root", type=Path, default=ROOT / "data/indexes/full-concordance")
    parser.add_argument("--checkpoint-root", type=Path, default=ROOT / "data/intermediate/full-concordance")
    parser.add_argument("--allow-incomplete", action="store_true",
                        help="build a clearly labeled partial-corpus index")
    parser.add_argument("--exclude-exact-duplicates", action="store_true",
                        help="keep one deterministic representative per exact duplicate group")
    parser.add_argument("--sqlite-cache-mb", type=int, default=256)
    parser.add_argument("--duplicate-report", type=Path,
                        help="exclude reviewed suggestions from a Rust duplicate report")
    args = parser.parse_args()
    if not 32 <= args.sqlite_cache_mb <= 4096:
        parser.error("--sqlite-cache-mb must be between 32 and 4096")
    if not args.ingestion_manifest.is_file():
        print(f"ingestion manifest not found: {args.ingestion_manifest}", file=sys.stderr)
        return 2
    ingestion = json.loads(args.ingestion_manifest.read_text(encoding="utf-8"))
    summary = ingestion.get("summary", {})
    complete_ingestion = summary.get("complete") is True
    if not complete_ingestion and not args.allow_incomplete:
        print("full concordance requires a complete ingestion manifest; use --allow-incomplete only for partial data",
              file=sys.stderr)
        return 2
    records = ingestion.get("records")
    metadata_sha256 = ingestion.get("metadata", {}).get("sha256")
    if not isinstance(records, dict) or not isinstance(metadata_sha256, str):
        print("ingestion manifest is missing records or a metadata checksum", file=sys.stderr)
        return 2

    eligible, excluded, errors = [], [], []
    for book_id, record in records.items():
        if not isinstance(record, dict) or record.get("status") != "downloaded":
            excluded.append({"id": book_id, "reason": "source object was not downloaded"})
            continue
        year, split = record.get("reported_year"), record.get("split")
        if not isinstance(year, int) or not 1400 <= year <= 1919:
            excluded.append({"id": book_id, "reason": "source-reported year missing or outside 1400–1919"})
            continue
        if split not in {"train", "validation", "test"}:
            errors.append({"id": book_id, "reason": "invalid official split"})
            continue
        path = args.raw_dir / split / f"{book_id}.txt"
        try:
            observed_sha = sha256_file(path)
        except OSError as error:
            errors.append({"id": book_id, "reason": f"cannot read source: {error}"})
            continue
        if observed_sha != record.get("sha256"):
            errors.append({"id": book_id, "reason": "source checksum differs from ingestion manifest"})
            continue
        eligible.append({**record, "id": book_id, "path": path, "sha256": observed_sha,
                         "period": f"{year // 100 * 100}s"})
    duplicate_groups_by_hash: dict[str, list[dict]] = {}
    for book in eligible:
        duplicate_groups_by_hash.setdefault(book["sha256"], []).append(book)
    duplicate_groups = []
    for digest, group in sorted(duplicate_groups_by_hash.items()):
        if len(group) < 2:
            continue
        group.sort(key=lambda item: (item["reported_year"], int(item["id"])))
        duplicate_groups.append({"sha256": digest, "book_ids": [item["id"] for item in group]})
        if args.exclude_exact_duplicates:
            excluded.extend({"id": item["id"], "reason": "exact byte-identical source duplicate",
                             "duplicate_of": group[0]["id"]} for item in group[1:])
    if args.exclude_exact_duplicates:
        excluded_ids = {item["id"] for item in excluded}
        eligible = [book for book in eligible if book["id"] not in excluded_ids]
    report_hash = None
    if args.duplicate_report:
        try:
            eligible, reviewed, report_hash = apply_report(eligible, args.duplicate_report, metadata_sha256)
            excluded.extend(reviewed)
        except (OSError, ValueError, KeyError, TypeError) as error:
            parser.error(str(error))
    if errors and not args.allow_incomplete:
        print(json.dumps({"source_errors": errors[:25], "error_count": len(errors)}, indent=2), file=sys.stderr)
        return 2
    if not eligible:
        print("no checksum-verified, date-eligible source books are available", file=sys.stderr)
        return 2

    dataset_fingerprint = fingerprint(metadata_sha256, eligible, args.exclude_exact_duplicates)
    if report_hash:
        dataset_fingerprint = hashlib.sha256(f"{dataset_fingerprint}:{report_hash}".encode()).hexdigest()
    profile = "full-corpus" if complete_ingestion and not errors else "partial-corpus"
    output = args.output_root / f"{profile}-{dataset_fingerprint}"
    checkpoint = args.checkpoint_root / f"{dataset_fingerprint}.sqlite"
    db = connect(checkpoint, dataset_fingerprint, args.sqlite_cache_mb)
    for index, book in enumerate(sorted(eligible, key=lambda item: (item["reported_year"], int(item["id"]))), 1):
        try:
            added = add_book(db, book)
        except (OSError, UnicodeError, sqlite3.Error) as error:
            db.close()
            print(f"indexing book {book['id']} failed: {error}", file=sys.stderr)
            return 2
        if index % 100 == 0 or index == len(eligible):
            print(f"indexed or resumed {index:,}/{len(eligible):,} books; added {added:,} passages in the last book",
                  file=sys.stderr, flush=True)

    totals = db.execute("""SELECT COUNT(*),(SELECT COUNT(*) FROM postings),
        COALESCE(SUM(passage_count),0) FROM books""").fetchone()
    period_rows = db.execute("""SELECT period,COUNT(*),SUM(passage_count)
        FROM books GROUP BY period ORDER BY period""").fetchall()
    if output.exists():
        db.close()
        try:
            existing = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            db_path = output / "concordance.sqlite"
            if existing.get("dataset_fingerprint") == dataset_fingerprint and db_path.is_file():
                print(json.dumps({"output": str(output), **existing["summary"],
                                  "profile": existing["profile"], "complete": existing["complete"],
                                  "reused": True}, indent=2))
                return 0
        except (OSError, KeyError, TypeError, json.JSONDecodeError):
            pass
        raise ValueError(f"refusing to overwrite an incomplete or mismatched concordance artifact: {output}")

    temporary_output = output.with_name(output.name + ".part")
    if temporary_output.exists():
        import shutil
        shutil.rmtree(temporary_output)
    temporary_output.mkdir(parents=True, exist_ok=True)
    published_db_path = temporary_output / "concordance.sqlite"
    published_db = sqlite3.connect(published_db_path)
    db.backup(published_db)
    published_db.execute("ANALYZE")
    published_db.execute("PRAGMA optimize")
    published_db.close()
    complete = profile == "full-corpus" and not errors and totals[0] == len(eligible)
    artifact_manifest = {
        "schema_version": SCHEMA_VERSION, "dataset": "PG-19", "profile": profile,
        "complete": complete, "dataset_fingerprint": dataset_fingerprint,
        "metadata_sha256": metadata_sha256, "pipeline": PIPELINE_VERSION,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {"tokenizer": TOKEN_COUNT_PIPELINE, "sqlite_cache_mb": args.sqlite_cache_mb,
                          "duplicate_report_sha256": report_hash,
                          "exclude_exact_duplicates": args.exclude_exact_duplicates},
        "summary": {"metadata_identifier_count": summary.get("listed_identifier_count"),
                    "eligible_book_count": totals[0], "passage_count": totals[2],
                    "posting_count": totals[1], "exact_duplicate_group_count": len(duplicate_groups),
                    "exact_duplicate_book_count": sum(len(group["book_ids"]) for group in duplicate_groups),
                    "excluded_exact_duplicate_count": sum(1 for item in excluded
                                                           if item.get("reason") == "exact byte-identical source duplicate"),
                    "excluded_record_count": len(excluded), "error_count": len(errors)},
        "periods": [{"period": period, "books": books, "passages": passages}
                    for period, books, passages in period_rows],
        "exact_duplicate_groups": duplicate_groups, "excluded_records": excluded, "errors": errors,
        "database": {"path": "concordance.sqlite", "tables": {
            "passages": ["passage_id", "book_id", "title", "year", "period", "split", "source_url", "text", "original_start_byte", "original_end_byte"],
            "postings": ["token", "passage_pk", "positions_json"],
        }},
        "limitations": ["This index is a local SQLite artifact; serving requires the Go API and checksum-verified source texts to remain available.",
                        "Author and language fields are not supplied by the verified PG-19 metadata.",
                        "A partial-corpus index must not be presented as complete PG-19 coverage."],
    }
    (temporary_output / "manifest.json").write_text(
        json.dumps(artifact_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary_output.rename(output)
    db.close()
    print(json.dumps({"output": str(output), **artifact_manifest["summary"],
                      "profile": profile, "complete": complete}, indent=2))
    return 1 if errors and not args.allow_incomplete else 0


if __name__ == "__main__":
    raise SystemExit(main())
