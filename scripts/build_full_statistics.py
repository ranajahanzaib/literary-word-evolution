#!/usr/bin/env python3
"""Build resumable, full-corpus unigram statistics from a PG-19 ingestion manifest.

Per-book counts are checkpointed in SQLite and period aggregates are exported as
columnar Parquet shards. This pipeline does not train embeddings or build passage indexes.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import polars as pl

from build_starter import TOKEN_COUNT_PIPELINE, clean_source_text, rust_count_documents
from temporal_periods import SUPPORTED_PERIOD_WIDTHS, period_label
from duplicate_exclusions import apply_report

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_RAW = ROOT / "data/raw/pg19"
DEFAULT_INGESTION = ROOT / "data/manifests/pg19-full-ingestion.json"
TOKENIZER_VERSION = "lexicon-atlas-tokenizer 0.1.0"
STATISTICS_PIPELINE = "pg19-rust-unigram-configurable-period-statistics-v2"
SCHEMA_VERSION = 2


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def canonical_fingerprint(metadata_sha256: str, records: list[dict],
                          exclude_exact_duplicates: bool, period_width_years: int,
                          year_from: int, year_to: int) -> str:
    payload = {
        "source": "google-deepmind/pg19",
        "metadata_sha256": metadata_sha256,
        "token_count_pipeline": TOKEN_COUNT_PIPELINE,
        "statistics_pipeline": STATISTICS_PIPELINE,
        "exclude_exact_duplicates": exclude_exact_duplicates,
        "period_width_years": period_width_years,
        "year_from": year_from,
        "year_to": year_to,
        "schema_version": SCHEMA_VERSION,
        "records": [{key: record[key] for key in ("id", "reported_year", "split", "sha256")}
                    for record in sorted(records, key=lambda item: int(item["id"]))],
    }
    serialized = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


def initialize_database(path: Path, fingerprint: str, cache_mb: int) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA synchronous=NORMAL")
    connection.execute("PRAGMA temp_store=FILE")
    connection.execute(f"PRAGMA cache_size=-{cache_mb * 1024}")
    connection.executescript("""
        CREATE TABLE IF NOT EXISTS run_metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS books (
            book_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            reported_year INTEGER NOT NULL,
            period TEXT NOT NULL,
            split TEXT NOT NULL,
            source_sha256 TEXT NOT NULL,
            token_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS document_counts (
            book_id TEXT NOT NULL,
            period TEXT NOT NULL,
            term TEXT NOT NULL,
            count INTEGER NOT NULL,
            PRIMARY KEY (book_id, term),
            FOREIGN KEY(book_id) REFERENCES books(book_id)
        );
        CREATE INDEX IF NOT EXISTS document_counts_period_term
            ON document_counts(period, term, book_id);
    """)
    stored = connection.execute(
        "SELECT value FROM run_metadata WHERE key='fingerprint'"
    ).fetchone()
    stored_schema = connection.execute(
        "SELECT value FROM run_metadata WHERE key='schema_version'"
    ).fetchone()
    if stored and stored[0] != fingerprint:
        connection.close()
        raise ValueError("checkpoint database fingerprint does not match the current source snapshot")
    if stored_schema and stored_schema[0] != str(SCHEMA_VERSION):
        connection.close()
        raise ValueError("checkpoint database schema version is incompatible with this builder")
    connection.execute(
        "INSERT OR REPLACE INTO run_metadata(key, value) VALUES ('fingerprint', ?)", (fingerprint,)
    )
    connection.execute(
        "INSERT OR REPLACE INTO run_metadata(key, value) VALUES ('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    connection.commit()
    return connection


def write_parquet_rows(cursor: sqlite3.Cursor, output_dir: Path, filename_prefix: str,
                       schema: dict[str, pl.DataType], batch_size: int = 100_000) -> tuple[list[str], int]:
    paths = []
    row_count = 0
    part = 0
    while rows := cursor.fetchmany(batch_size):
        frame = pl.DataFrame(rows, schema=schema, orient="row")
        filename = f"{filename_prefix}-{part:05d}.parquet"
        frame.write_parquet(output_dir / filename, compression="zstd")
        paths.append(filename)
        row_count += len(rows)
        part += 1
    return paths, row_count


def parquet_column_sum(paths: list[Path], column: str) -> int:
    if not paths:
        return 0
    value = pl.scan_parquet([str(path) for path in paths]).select(
        pl.col(column).sum()
    ).collect(engine="streaming").item()
    return int(value or 0)


def checkpoint_batch(connection: sqlite3.Connection, pending: list[tuple[dict, str]],
                     counts: list[dict[str, int]]) -> None:
    with connection:
        for (item, _text), term_counts in zip(pending, counts, strict=True):
            connection.execute("DELETE FROM document_counts WHERE book_id=?", (item["id"],))
            connection.execute("""INSERT OR REPLACE INTO books
                (book_id,title,reported_year,period,split,source_sha256,token_count)
                VALUES (?,?,?,?,?,?,?)""",
                (item["id"], item.get("title", ""), item["reported_year"], item["period"],
                 item["split"], item["sha256"], sum(term_counts.values())))
            connection.executemany(
                "INSERT INTO document_counts(book_id,period,term,count) VALUES (?,?,?,?)",
                ((item["id"], item["period"], term, count) for term, count in term_counts.items()),
            )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW)
    parser.add_argument("--ingestion-manifest", type=Path, default=DEFAULT_INGESTION)
    parser.add_argument("--output-root", type=Path, default=ROOT / "data/processed/full-statistics")
    parser.add_argument("--checkpoint-root", type=Path, default=ROOT / "data/intermediate/full-statistics")
    parser.add_argument("--allow-incomplete", action="store_true",
                        help="process available books and label the output partial")
    parser.add_argument("--exclude-exact-duplicates", action="store_true",
                        help="keep one deterministic representative per exact byte-identical source group")
    parser.add_argument("--duplicate-report", type=Path,
                        help="exclude reviewed suggestions from a Rust duplicate report")
    parser.add_argument("--period-width-years", type=int, choices=SUPPORTED_PERIOD_WIDTHS, default=100,
                        help="calendar-aligned frequency periods: 1, 10, 25, 50, or 100 years (default: 100)")
    parser.add_argument("--year-from", type=int, default=1400,
                        help="first included source-reported year (1400–1919; default: 1400)")
    parser.add_argument("--year-to", type=int, default=1919,
                        help="last included source-reported year (1400–1919; default: 1919)")
    parser.add_argument("--batch-books", type=int, default=4,
                        help="books per Rust counting request (1–128)")
    parser.add_argument("--sqlite-cache-mb", type=int, default=256,
                        help="SQLite page cache budget in MiB (32–4096)")
    args = parser.parse_args()
    if not 1 <= args.batch_books <= 128:
        parser.error("--batch-books must be between 1 and 128")
    if not 32 <= args.sqlite_cache_mb <= 4096:
        parser.error("--sqlite-cache-mb must be between 32 and 4096")
    if not 1400 <= args.year_from <= 1919 or not 1400 <= args.year_to <= 1919 or args.year_from > args.year_to:
        parser.error("--year-from and --year-to must be ordered years within 1400–1919")
    if not args.ingestion_manifest.is_file():
        print(f"ingestion manifest not found: {args.ingestion_manifest}", file=sys.stderr)
        return 2
    build_started = time.monotonic()

    ingestion = json.loads(args.ingestion_manifest.read_text(encoding="utf-8"))
    ingestion_summary = ingestion.get("summary", {})
    ingestion_complete = ingestion_summary.get("complete") is True
    if not ingestion_complete and not args.allow_incomplete:
        print("full statistics require a complete raw-ingestion manifest; use --allow-incomplete only for a labeled partial profile",
              file=sys.stderr)
        return 2
    metadata_sha256 = ingestion.get("metadata", {}).get("sha256")
    records = ingestion.get("records")
    if not isinstance(metadata_sha256, str) or not isinstance(records, dict):
        print("ingestion manifest is missing its metadata checksum or records map", file=sys.stderr)
        return 2

    eligible = []
    excluded = []
    errors = []
    for book_id, record in records.items():
        if not isinstance(record, dict) or record.get("status") != "downloaded":
            excluded.append({"id": book_id, "reason": f"ingestion status: {record.get('status', 'unknown') if isinstance(record, dict) else 'invalid record'}"})
            continue
        year = record.get("reported_year")
        split = record.get("split")
        if not isinstance(year, int) or not 1400 <= year <= 1919:
            excluded.append({"id": book_id, "reason": "source-reported year missing or outside 1400–1919"})
            continue
        if not args.year_from <= year <= args.year_to:
            excluded.append({"id": book_id, "reason": f"source-reported year outside configured {args.year_from}–{args.year_to} analysis range"})
            continue
        if split not in {"train", "validation", "test"}:
            errors.append({"id": book_id, "reason": "invalid official split"})
            continue
        path = args.raw_dir / split / f"{book_id}.txt"
        try:
            observed_sha256 = sha256_file(path)
        except OSError as error:
            errors.append({"id": book_id, "reason": f"cannot read source object: {error}"})
            continue
        if observed_sha256 != record.get("sha256"):
            errors.append({"id": book_id, "reason": "local source checksum differs from ingestion manifest"})
            continue
        eligible.append({**record, "id": book_id, "path": path, "sha256": observed_sha256,
                         "period": period_label(year, args.period_width_years)})

    hash_groups: dict[str, list[dict]] = {}
    for item in eligible:
        hash_groups.setdefault(item["sha256"], []).append(item)
    exact_duplicate_groups = []
    for digest, group in sorted(hash_groups.items()):
        if len(group) < 2:
            continue
        group = sorted(group, key=lambda item: (item["reported_year"], int(item["id"])))
        exact_duplicate_groups.append({"sha256": digest, "book_ids": [item["id"] for item in group]})
        if args.exclude_exact_duplicates:
            for duplicate in group[1:]:
                excluded.append({"id": duplicate["id"], "reason": "exact byte-identical source duplicate",
                                 "duplicate_of": group[0]["id"], "sha256": digest})
    if args.exclude_exact_duplicates and exact_duplicate_groups:
        excluded_ids = {item["id"] for item in excluded}
        eligible = [item for item in eligible if item["id"] not in excluded_ids]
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
        print("no checksum-verified, date-eligible source books are available for statistics", file=sys.stderr)
        return 2

    fingerprint = canonical_fingerprint(metadata_sha256, eligible, args.exclude_exact_duplicates,
                                        args.period_width_years, args.year_from, args.year_to)
    if report_hash:
        fingerprint = hashlib.sha256(f"{fingerprint}:{report_hash}".encode()).hexdigest()
    profile = "full-corpus" if ingestion_complete and not errors else "partial-corpus"
    checkpoint = args.checkpoint_root / f"{fingerprint}.sqlite"
    connection = initialize_database(checkpoint, fingerprint, args.sqlite_cache_mb)
    rust_lexer = ROOT / "target/release/lexicon"
    if not rust_lexer.is_file():
        print("Rust CLI not found; build it first with `make rust-build`", file=sys.stderr)
        return 2

    pending = []
    processed_books = connection.execute("SELECT COUNT(*) FROM books").fetchone()[0]
    next_progress = (processed_books // 100 + 1) * 100
    if processed_books:
        print(f"resuming from {processed_books:,} checkpointed books", file=sys.stderr, flush=True)
    for record in sorted(eligible, key=lambda item: (item["reported_year"], int(item["id"]))):
        cached = connection.execute(
            "SELECT source_sha256 FROM books WHERE book_id=?", (record["id"],)
        ).fetchone()
        if cached and cached[0] == record["sha256"]:
            continue
        try:
            text = clean_source_text(record["path"].read_text(encoding="utf-8"))
        except (OSError, UnicodeError) as error:
            errors.append({"id": record["id"], "reason": f"cannot decode source text: {error}"})
            continue
        pending.append((record, text))
        if len(pending) < args.batch_books:
            continue
        counts = rust_count_documents([text for _record, text in pending], rust_lexer)
        checkpoint_batch(connection, pending, counts)
        processed_books += len(pending)
        if processed_books >= next_progress or processed_books == len(eligible):
            print(f"counted {processed_books:,}/{len(eligible):,} eligible books", file=sys.stderr, flush=True)
            next_progress = (processed_books // 100 + 1) * 100
        pending.clear()

    if pending:
        counts = rust_count_documents([text for _record, text in pending], rust_lexer)
        checkpoint_batch(connection, pending, counts)
        processed_books += len(pending)
        print(f"counted {processed_books:,}/{len(eligible):,} eligible books", file=sys.stderr, flush=True)

    if errors:
        profile = "partial-corpus"
    actual_books = connection.execute("SELECT COUNT(*) FROM books").fetchone()[0]
    actual_tokens = connection.execute("SELECT COALESCE(SUM(token_count),0) FROM books").fetchone()[0]
    period_rows = connection.execute("""SELECT period, COUNT(*), SUM(token_count)
        FROM books GROUP BY period ORDER BY period""").fetchall()
    observed_year_range = connection.execute("SELECT MIN(reported_year), MAX(reported_year) FROM books").fetchone()
    output = args.output_root / f"{profile}-{fingerprint}"
    if output.is_dir():
        try:
            prior_artifact = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
            expected_files = [output / "books" / name
                              for name in prior_artifact["tables"]["books"]["parts"]]
            for period in prior_artifact["periods"]:
                expected_files.extend(output / "frequencies" / period["period"] / name
                                      for name in period["parquet_parts"])
        except (OSError, KeyError, TypeError, json.JSONDecodeError) as error:
            connection.close()
            raise ValueError(f"existing versioned artifact is incomplete: {output}: {error}") from error
        if prior_artifact.get("dataset_fingerprint") != fingerprint or not all(path.is_file() for path in expected_files):
            connection.close()
            raise ValueError(f"refusing to overwrite a mismatched or incomplete versioned artifact: {output}")
        connection.close()
        print(json.dumps({"output": str(output), **prior_artifact.get("summary", {}),
                          "profile": prior_artifact.get("profile"),
                          "complete": prior_artifact.get("complete"), "reused": True}, indent=2))
        return 0
    temporary_output = output.with_name(output.name + ".part")
    if temporary_output.exists():
        shutil.rmtree(temporary_output)
    temporary_output.mkdir(parents=True)

    books_dir = temporary_output / "books"
    books_dir.mkdir()
    books_cursor = connection.execute("""SELECT book_id,title,reported_year,period,split,source_sha256,token_count
        FROM books ORDER BY reported_year, CAST(book_id AS INTEGER)""")
    book_parts, exported_books = write_parquet_rows(books_cursor, books_dir, "part", {
        "book_id": pl.String, "title": pl.String, "reported_year": pl.Int64,
        "period": pl.String, "split": pl.String, "source_sha256": pl.String,
        "token_count": pl.Int64,
    }, batch_size=5_000)

    period_exports = []
    for period, book_count, token_count in period_rows:
        period_dir = temporary_output / "frequencies" / period
        period_dir.mkdir(parents=True)
        cursor = connection.execute("""SELECT period,term,SUM(count),COUNT(*)
            FROM document_counts WHERE period=? GROUP BY period,term ORDER BY term""", (period,))
        parts, term_rows = write_parquet_rows(cursor, period_dir, "part", {
            "period": pl.String, "term": pl.String, "count": pl.Int64,
            "books_containing": pl.Int64,
        })
        parquet_paths = [period_dir / name for name in parts]
        if parquet_column_sum(parquet_paths, "count") != token_count:
            raise ValueError(f"Parquet frequency totals do not match the {period} token denominator")
        period_exports.append({"period": period, "books": book_count, "tokens": token_count,
                               "term_rows": term_rows, "parquet_parts": parts})

    if exported_books != actual_books:
        raise ValueError("book Parquet row count does not match the checkpoint database")
    book_paths = [books_dir / name for name in book_parts]
    if parquet_column_sum(book_paths, "token_count") != actual_tokens:
        raise ValueError("book Parquet token totals do not match the checkpoint database")

    complete = profile == "full-corpus" and not errors and exported_books == len(eligible)
    try:
        checkpoint_display_path = checkpoint.relative_to(ROOT).as_posix()
    except ValueError:
        checkpoint_display_path = str(checkpoint)
    artifact_manifest = {
        "schema_version": SCHEMA_VERSION,
        "dataset": "PG-19",
        "profile": profile,
        "complete": complete,
        "dataset_fingerprint": fingerprint,
        "source": "google-deepmind/pg19",
        "metadata_sha256": metadata_sha256,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "configuration": {"token_count_pipeline": TOKEN_COUNT_PIPELINE,
                          "statistics_pipeline": STATISTICS_PIPELINE,
                          "duplicate_report_sha256": report_hash,
                          "exclude_exact_duplicates": args.exclude_exact_duplicates,
                          "period_width_years": args.period_width_years,
                          "analysis_year_range": {"from": args.year_from, "to": args.year_to},
                          "sqlite_cache_mb": args.sqlite_cache_mb,
                          "batch_books": args.batch_books},
        "software": {"builder": "scripts/build_full_statistics.py",
                     "tokenizer": TOKENIZER_VERSION, "polars": pl.__version__},
        "summary": {"metadata_identifier_count": ingestion_summary.get("listed_identifier_count"),
                    "ingestion_checked_identifier_count": ingestion_summary.get("checked_identifier_count"),
                    "imported_book_count": actual_books, "eligible_book_count": exported_books,
                    "eligible_token_count": actual_tokens, "excluded_record_count": len(excluded),
                    "source_bytes": sum(int(item.get("bytes", 0) or 0) for item in eligible),
                    "observed_year_min": observed_year_range[0], "observed_year_max": observed_year_range[1],
                    "processing_seconds": round(time.monotonic() - build_started, 3),
                    "exact_duplicate_group_count": len(exact_duplicate_groups),
                    "exact_duplicate_book_count": sum(len(group["book_ids"]) for group in exact_duplicate_groups),
                    "excluded_exact_duplicate_count": sum(1 for record in excluded
                                                           if record.get("reason") == "exact byte-identical source duplicate"),
                    "error_count": len(errors), "unique_period_term_count": sum(x["term_rows"] for x in period_exports)},
        "exact_duplicate_groups": exact_duplicate_groups,
        "periods": period_exports,
        "excluded_records": excluded,
        "errors": errors,
        "checkpoint": checkpoint_display_path,
        "tables": {"books": {"path": "books/*.parquet", "parts": book_parts},
                   "frequencies": "frequencies/{period}/*.parquet",
                   "frequency_columns": ["period", "term", "count", "books_containing"]},
        "limitations": ["This artifact contains unigram statistics only; it does not include collocations, passages, embeddings, or author metadata.",
                        "A partial-corpus profile must not be presented as full PG-19 coverage."],
    }
    (temporary_output / "manifest.json").write_text(
        json.dumps(artifact_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary_output.rename(output)
    connection.close()
    print(json.dumps({"output": str(output), **artifact_manifest["summary"],
                      "profile": profile, "complete": complete}, indent=2))
    return 1 if errors and not args.allow_incomplete else 0


if __name__ == "__main__":
    raise SystemExit(main())
