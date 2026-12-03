#!/usr/bin/env python3
"""Search a local full-corpus SQLite concordance index with source-backed KWIC results."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import sys
from collections import OrderedDict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from build_starter import PLACEHOLDER_RE, WORD_RE, tokenize  # noqa: E402


def matching_span(text: str, query_tokens: list[str], mode: str,
                  raw_query_tokens: list[str], case_sensitive: bool) -> tuple[int, int] | None:
    searchable = PLACEHOLDER_RE.sub(lambda match: " " * len(match.group()), text)
    matches = list(WORD_RE.finditer(searchable))
    normalized = [tokenize(match.group())[0] for match in matches]
    width = 1 if mode in {"word", "prefix"} else len(query_tokens)
    for start in range(max(0, len(matches) - width + 1)):
        observed = normalized[start:start + width]
        if mode == "prefix":
            matches_query = observed[0].startswith(query_tokens[0])
        else:
            matches_query = observed == query_tokens
        if not matches_query:
            continue
        if case_sensitive:
            original_tokens = [match.group() for match in matches[start:start + width]]
            expected = raw_query_tokens
            if mode == "prefix":
                if not original_tokens[0].startswith(expected[0]):
                    continue
            elif original_tokens != expected:
                continue
        return matches[start].start(), matches[start + width - 1].end()
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, required=True, help="concordance.sqlite path")
    parser.add_argument("--raw-dir", type=Path, default=ROOT / "data/raw/pg19")
    parser.add_argument("--query", required=True)
    parser.add_argument("--mode", choices=("word", "phrase", "prefix"), default="word")
    parser.add_argument("--case-sensitive", action="store_true")
    parser.add_argument("--period")
    parser.add_argument("--year-from", type=int)
    parser.add_argument("--year-to", type=int)
    parser.add_argument("--book-id")
    parser.add_argument("--context", type=int, default=80)
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()
    if args.context < 0 or args.context > 400:
        parser.error("--context must be between 0 and 400 characters")
    if args.limit < 1 or args.limit > 100:
        parser.error("--limit must be between 1 and 100")
    if args.offset < 0 or args.offset > 100_000:
        parser.error("--offset must be between 0 and 100000")
    raw_query_tokens = [match.group() for match in WORD_RE.finditer(args.query)]
    query_tokens = tokenize(args.query)
    if not query_tokens or (args.mode != "phrase" and len(query_tokens) != 1):
        parser.error("word and prefix queries require one token; phrase queries require one or more tokens")
    if args.mode == "prefix" and len(query_tokens[0]) < 2:
        parser.error("prefix queries require at least two normalized characters")
    if not args.index.is_file():
        print(f"index not found: {args.index}", file=sys.stderr)
        return 2

    db = sqlite3.connect(f"file:{args.index}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    metadata = dict(db.execute("SELECT key,value FROM metadata").fetchall())
    if metadata.get("schema_version") != "1":
        print("unsupported concordance index schema", file=sys.stderr)
        return 2

    sql = """SELECT DISTINCT p.passage_pk,p.passage_id,p.book_id,p.title,p.year,p.period,p.split,
        p.source_url,p.original_start_byte,p.original_end_byte,b.source_sha256
        FROM passages p JOIN books b ON b.book_id=p.book_id JOIN postings t ON t.passage_pk=p.passage_pk"""
    predicates, parameters = [], []
    if args.mode == "prefix":
        predicates.append("t.token GLOB ?")
        parameters.append(query_tokens[0] + "*")
    elif args.mode == "word":
        predicates.append("t.token=?")
        parameters.append(query_tokens[0])
    else:
        unique_tokens = list(dict.fromkeys(query_tokens))
        placeholders = ",".join("?" for _ in unique_tokens)
        sql = """SELECT p.passage_pk,p.passage_id,p.book_id,p.title,p.year,p.period,p.split,
            p.source_url,p.original_start_byte,p.original_end_byte,b.source_sha256
            FROM passages p JOIN books b ON b.book_id=p.book_id JOIN postings t ON t.passage_pk=p.passage_pk"""
        predicates.append(f"t.token IN ({placeholders})")
        parameters.extend(unique_tokens)
    if args.period:
        predicates.append("p.period=?")
        parameters.append(args.period)
    if args.year_from is not None:
        predicates.append("p.year>=?")
        parameters.append(args.year_from)
    if args.year_to is not None:
        predicates.append("p.year<=?")
        parameters.append(args.year_to)
    if args.book_id:
        predicates.append("p.book_id=?")
        parameters.append(args.book_id)
    if predicates:
        sql += " WHERE " + " AND ".join(predicates)
    if args.mode == "phrase":
        sql += " GROUP BY p.passage_pk HAVING COUNT(DISTINCT t.token)=?"
        parameters.append(len(unique_tokens))
    sql += " ORDER BY p.year,CAST(p.book_id AS INTEGER),p.original_start_byte"

    results, source_files, matched_count = [], OrderedDict(), 0
    has_more = False
    for passage in db.execute(sql, parameters):
        book_id = passage["book_id"]
        if book_id in source_files:
            source_file = source_files.pop(book_id)
            source_files[book_id] = source_file
        else:
            path = args.raw_dir / passage["split"] / f"{passage['book_id']}.txt"
            try:
                source_file = path.open("rb")
                digest = hashlib.sha256()
                for block in iter(lambda: source_file.read(1024 * 1024), b""):
                    digest.update(block)
                source_file.seek(0)
                if digest.hexdigest() != passage["source_sha256"]:
                    source_file.close()
                    source_file = None
            except OSError:
                source_file = None
            if source_file:
                source_files[book_id] = source_file
                while len(source_files) > 16:
                    _old_id, old_file = source_files.popitem(last=False)
                    old_file.close()
        if source_file is None:
            continue
        start = passage["original_start_byte"]
        end = passage["original_end_byte"]
        try:
            source_file.seek(start)
            sentence = source_file.read(end - start).decode("utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        span = matching_span(sentence, query_tokens, args.mode, raw_query_tokens, args.case_sensitive)
        if span is None:
            continue
        match_start, match_end = span
        match_start_byte = start + len(sentence[:match_start].encode("utf-8"))
        match_end_byte = start + len(sentence[:match_end].encode("utf-8"))
        result = {
            "passage_id": passage["passage_id"], "book_id": passage["book_id"],
            "title": passage["title"], "year": passage["year"], "period": passage["period"],
            "split": passage["split"], "source_url": passage["source_url"],
            "text": sentence, "context_left": sentence[max(0, match_start - args.context):match_start],
            "match_text": sentence[match_start:match_end],
            "context_right": sentence[match_end:match_end + args.context],
            "original_start_byte": match_start_byte, "original_end_byte": match_end_byte,
            "sentence_start_byte": start, "sentence_end_byte": end,
        }
        matched_count += 1
        if matched_count > args.offset:
            results.append(result)
        if len(results) > args.limit:
            has_more = True
            results.pop()
            break

    for source_file in source_files.values():
        source_file.close()
    db.close()
    print(json.dumps({"query": args.query, "mode": args.mode,
                      "case_sensitive": args.case_sensitive, "period": args.period,
                      "limit": args.limit, "offset": args.offset, "has_more": has_more,
                      "matching_passages_scanned": matched_count, "dataset_fingerprint": metadata.get("fingerprint"),
                      "results": results}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
