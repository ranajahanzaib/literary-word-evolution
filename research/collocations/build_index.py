#!/usr/bin/env python3
"""Build a read-only, all-target sentence-window collocation index from PG-19."""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import sys
from collections import Counter
from pathlib import Path

from build import DEFAULT_MANIFEST, DEFAULT_RAW, ROOT, STOPWORDS, sha256_file
from build_starter import TOKEN_COUNT_PIPELINE, tokenize
from source_text import source_sentences

SCHEMA = """
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE periods (period TEXT PRIMARY KEY, sentences INTEGER NOT NULL);
CREATE TABLE vocabulary (
  period TEXT NOT NULL, word TEXT NOT NULL, sentences INTEGER NOT NULL,
  PRIMARY KEY (period, word)
) WITHOUT ROWID;
CREATE INDEX vocabulary_word ON vocabulary(word);
CREATE TABLE associations (
  period TEXT NOT NULL, target TEXT NOT NULL, context TEXT NOT NULL,
  sentences INTEGER NOT NULL, left_pairs INTEGER NOT NULL, right_pairs INTEGER NOT NULL,
  books INTEGER NOT NULL, evidence TEXT NOT NULL,
  PRIMARY KEY (period, target, context)
) WITHOUT ROWID;
CREATE INDEX associations_target ON associations(target, period);
"""


def scan_book(book: dict, window: int, stopwords: set[str]):
    """Count each directed pair once per sentence, with raw directional token counts."""
    frequencies = Counter()
    pairs = {}
    sentence_count = 0
    source = book["path"].read_bytes().decode("utf-8")
    for sentence, start, end in source_sentences(source):
        tokens = tokenize(sentence)
        if not tokens:
            continue
        sentence_count += 1
        frequencies.update(set(tokens))
        seen = {}
        for i, target in enumerate(tokens):
            for j in range(max(0, i - window), min(len(tokens), i + window + 1)):
                context = tokens[j]
                if j == i or context == target or context in stopwords:
                    continue
                key = (target, context)
                counts = seen.setdefault(key, [0, 0])
                counts[0 if j < i else 1] += 1
        evidence = None
        for key, (left, right) in seen.items():
            if key not in pairs:
                if evidence is None:
                    evidence = json.dumps({
                        "book_id": book["id"], "title": book.get("title", ""),
                        "year": book["reported_year"], "text": sentence,
                        "original_start_byte": start, "original_end_byte": end,
                        "passage_id": f"pg19:{book['id']}:{start}-{end}",
                    }, ensure_ascii=False, separators=(",", ":"))
                pairs[key] = [0, 0, 0, evidence]
            value = pairs[key]
            value[0] += 1
            value[1] += left
            value[2] += right
    return sentence_count, frequencies, pairs


def build_index(manifest: Path, raw: Path, output: Path, window: int = 4,
                allow_incomplete: bool = False, include_stopwords: bool = False) -> dict:
    if not 1 <= window <= 20:
        raise ValueError("window must be between 1 and 20")
    ingestion = json.loads(manifest.read_text(encoding="utf-8"))
    complete = ingestion.get("summary", {}).get("complete") is True
    if not complete and not allow_incomplete:
        raise ValueError("a complete ingestion manifest is required; use --allow-incomplete for a partial index")
    records = ingestion.get("records")
    metadata_hash = ingestion.get("metadata", {}).get("sha256")
    if not isinstance(records, dict) or not isinstance(metadata_hash, str) or not metadata_hash:
        raise ValueError("manifest is missing records or metadata checksum")
    books = []
    excluded = 0
    for book_id, record in records.items():
        if (not isinstance(record, dict) or record.get("status") != "downloaded"
                or not isinstance(record.get("reported_year"), int)
                or not 1400 <= record["reported_year"] <= 1919
                or record.get("split") not in {"train", "validation", "test"}
                or not str(book_id).isdigit()):
            excluded += 1
            continue
        path = raw / record["split"] / f"{book_id}.txt"
        if not path.is_file() or sha256_file(path) != record.get("sha256"):
            raise ValueError(f"source checksum mismatch or missing file: {book_id}")
        books.append({**record, "id": str(book_id), "path": path})
    if not books:
        raise ValueError("no verified date-eligible books")
    books.sort(key=lambda book: (book["reported_year"], int(book["id"])))
    config = {
        "schema_version": "1", "window": str(window),
        "include_stopwords": str(include_stopwords).lower(),
        "tokenizer": TOKEN_COUNT_PIPELINE, "metadata_sha256": metadata_hash,
        "profile": "full-corpus" if complete else "partial-corpus",
    }
    fingerprint = hashlib.sha256(json.dumps(
        [config, [(b["id"], b["sha256"], b["reported_year"], b["split"]) for b in books]],
        sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    config["fingerprint"] = fingerprint
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.name + ".part")
    if temporary.exists():
        raise ValueError(f"temporary index already exists: {temporary}")
    try:
        with sqlite3.connect(temporary) as db:
            db.executescript(SCHEMA)
            db.executemany("INSERT INTO metadata VALUES (?, ?)", config.items())
            for book in books:
                period = f"{book['reported_year'] // 100 * 100}s"
                count, frequencies, pairs = scan_book(book, window, set() if include_stopwords else STOPWORDS)
                db.execute("INSERT INTO periods VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET sentences=sentences+excluded.sentences",
                           (period, count))
                db.executemany(
                    "INSERT INTO vocabulary VALUES (?, ?, ?) ON CONFLICT(period, word) DO UPDATE SET sentences=sentences+excluded.sentences",
                    ((period, word, count) for word, count in frequencies.items()))
                db.executemany(
                    """INSERT INTO associations VALUES (?, ?, ?, ?, ?, ?, 1, ?)
                    ON CONFLICT(period, target, context) DO UPDATE SET
                    sentences=sentences+excluded.sentences, left_pairs=left_pairs+excluded.left_pairs,
                    right_pairs=right_pairs+excluded.right_pairs, books=books+1""",
                    ((period, target, context, value[0], value[1], value[2], value[3])
                     for (target, context), value in pairs.items()))
                db.commit()
            db.executemany("INSERT INTO metadata VALUES (?, ?)",
                           [("book_count", str(len(books))), ("excluded_count", str(excluded))])
        temporary.replace(output)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return {**config, "book_count": len(books), "excluded_count": excluded, "output": str(output)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ingestion-manifest", type=Path, default=DEFAULT_MANIFEST)
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW)
    parser.add_argument("--output", type=Path, default=ROOT / "data/indexes/collocations.sqlite")
    parser.add_argument("--window", type=int, default=4)
    parser.add_argument("--allow-incomplete", action="store_true")
    parser.add_argument("--include-stopwords", action="store_true")
    args = parser.parse_args()
    try:
        result = build_index(args.ingestion_manifest, args.raw_dir, args.output, args.window,
                             args.allow_incomplete, args.include_stopwords)
    except (ValueError, OSError, sqlite3.Error) as error:
        print(error, file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
