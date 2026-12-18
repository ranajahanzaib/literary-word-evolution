#!/usr/bin/env python3
"""Export a versioned Parquet collection and a read-only DuckDB analytical database."""
from __future__ import annotations

import argparse
import json
import math
import shutil
import sqlite3
import sys
from collections import defaultdict
from contextlib import ExitStack
from pathlib import Path

import duckdb

try:
    from .analytical_schema import PARTITIONED, SCHEMA_VERSION, TABLES, columns
except ImportError:
    from analytical_schema import PARTITIONED, SCHEMA_VERSION, TABLES, columns

ROOT = Path(__file__).resolve().parents[1]


def literal(value):
    return "'" + str(value).replace("'", "''") + "'"


class Rows:
    def __init__(self, directory, stack):
        self.files = {name: stack.enter_context((directory / f"{name}.jsonl").open("w", encoding="utf-8"))
                      for name in TABLES}
        self.counts = dict.fromkeys(TABLES, 0)
        self.book_hashes = {}

    def add(self, table, **row):
        unknown = set(row) - {name for name, _ in columns(table)}
        if unknown:
            raise ValueError(f"unknown {table} columns: {unknown}")
        if table == "books":
            self.book_hashes[row["book_id"]] = row.get("source_sha256")
        self.files[table].write(json.dumps(row, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
        self.counts[table] += 1


def starter_rows(rows, data, include_passages=True):
    dataset = data["dataset"]
    books = dataset["books"]
    periods = {p["period"]: p for p in data["periods"]}
    authors = {}
    author_books = defaultdict(set)
    author_terms = defaultdict(set)
    passage_ids = set()
    for book in books:
        book_id = book["id"]
        rows.add("books", book_id=book_id, title=book.get("title"), year=book.get("year"),
                 split=book.get("split"), source_url=book.get("source_url"),
                 source_sha256=book.get("sha256"), tokens=book.get("tokens"))
        rows.add("documents", document_id=f"pg19:{book_id}", book_id=book_id,
                 source_sha256=book.get("sha256"), status="indexed")
        for author in book.get("authors", []):
            if not author.get("id"):
                continue
            authors[author["id"]] = author
            rows.add("book_authors", book_id=book_id, author_id=author["id"], role=author.get("role"))
            if author.get("role") == "author":
                period = next((p for p in periods if period_contains(p, book["year"], dataset.get("frequency_period_width_years", 100))), None)
                if period:
                    author_books[(author["id"], period)].add(book_id)
    for author in authors.values():
        rows.add("authors", author_id=author["id"], name=author.get("name"), catalog_role=author.get("catalog_role"))
    for period, p in periods.items():
        rows.add("periods", period=period, tokens=p["tokens"], books=p["books"])
        rows.add("corpus_statistics", period=period, tokens=p["tokens"], books=p["books"])
    for term, analysis in data["analyses"].items():
        kind = "phrase" if " " in term else "unigram"
        rows.add("vocabulary", term=term, term_type=kind)
        for period, count in analysis["counts"].items():
            tokens = periods[period]["tokens"]
            rows.add("word_frequencies", period=period, term=term, raw_count=count["count"],
                     books_containing=count["books_containing"], eligible_tokens=tokens,
                     per_million=count["count"] * 1_000_000 / tokens if tokens else None)
        for passage in analysis.get("passages", []) if include_passages else []:
            pid = passage.get("passage_id")
            if not pid or pid in passage_ids:
                continue
            passage_ids.add(pid)
            book_id = passage["book_id"]
            rows.add("passages", passage_id=pid, document_id=f"pg19:{book_id}", book_id=book_id,
                     text=passage.get("text"), original_start_byte=passage.get("original_start_byte"),
                     original_end_byte=passage.get("original_end_byte"))
    for term, counts in data.get("document_counts", {}).items():
        if len(counts) != len(books):
            raise ValueError("document count vector does not match book catalog")
        for book, count in zip(books, counts):
            if not count:
                continue
            rows.add("document_frequencies", document_id=f"pg19:{book['id']}", book_id=book["id"],
                     term=term, raw_count=count)
            year = book["year"]
            period = next((p for p in periods if period_contains(p, year, dataset.get("frequency_period_width_years", 100))), None)
            if period:
                for author in book.get("authors", []):
                    if author.get("role") == "author" and author.get("id"):
                        author_terms[(author["id"], period)].add(term)
    by_id = {book["id"]: book for book in books}
    for (author, period), ids in author_books.items():
        mattr = [by_id[id_]["mattr_1000"] for id_ in ids if by_id[id_].get("mattr_1000") is not None]
        rows.add("author_statistics", author_id=author, period=period, books=len(ids),
                 tokens=sum(by_id[id_].get("tokens", 0) for id_ in ids),
                 vocabulary_size=len(author_terms[(author, period)]),
                 mean_mattr=sum(mattr) / len(mattr) if mattr else None)


def period_contains(period, year, width=100):
    if period.endswith("s") and period[:-1].isdigit():
        start = int(period[:-1])
        return start <= year < start + width
    parts = period.split("-")
    return len(parts) == 2 and all(p.isdigit() for p in parts) and int(parts[0]) <= year <= int(parts[1])


def semantic_rows(rows, semantic, fingerprint):
    if semantic.get("dataset_fingerprint") != fingerprint:
        raise ValueError("semantic dataset fingerprint does not match")
    model = semantic["model"]
    for word, record in semantic["words"].items():
        for neighborhood in record.get("neighborhoods", []):
            for rank, neighbor in enumerate(neighborhood["neighbors"], 1):
                rows.add("semantic_neighbors", model=model, period=neighborhood["period"], target=word,
                         neighbor=neighbor["word"], rank=rank, cosine_similarity=neighbor.get("cosine_similarity"),
                         neighbor_count=neighbor.get("count"))
        for drift in record.get("drift", []):
            rows.add("semantic_drift", model=model, target=word, from_period=drift["from"], to_period=drift["to"],
                     cosine_displacement=drift.get("cosine_displacement"), neighbor_turnover=drift.get("neighbor_turnover"),
                     shared_neighbors=drift.get("shared_neighbors"))


def model_rows(rows, root, fingerprint):
    import numpy as np

    training = json.loads((root / "training-manifest.json").read_text())
    if training.get("dataset_fingerprint") != fingerprint:
        raise ValueError("training dataset fingerprint does not match")
    for path in sorted(root.glob("*/alignment-manifest.json")):
        alignment = json.loads(path.read_text())
        if alignment.get("dataset_fingerprint") != fingerprint:
            raise ValueError("alignment dataset fingerprint does not match")
        for diagnostic in alignment["diagnostics"]:
            period = diagnostic["period"]
            rows.add("alignment_runs", model=alignment["model"], period=period,
                     reference_period=alignment["reference_period"], anchor_count=diagnostic.get("anchor_count"),
                     alignment_rmse=diagnostic.get("alignment_rmse"), dataset_fingerprint=fingerprint)
            vector_path = path.parent / "aligned" / f"{period}.npz"
            if not vector_path.is_file():
                raise ValueError(f"aligned vectors missing: {vector_path}")
            with np.load(vector_path, allow_pickle=False) as arrays:
                vocabulary, vectors = arrays["vocabulary"], arrays["vectors"]
                if len(vocabulary) != len(vectors):
                    raise ValueError("aligned vocabulary and vector lengths differ")
                for term, vector in zip(vocabulary, vectors):
                    rows.add("embeddings", model=alignment["model"], period=period, term=str(term),
                             vector=vector.tolist(), alignment_reference=alignment["reference_period"])


def projection_rows(rows, projection, fingerprint):
    if projection.get("configuration", {}).get("dataset_fingerprint") != fingerprint:
        raise ValueError("projection dataset fingerprint does not match")
    for method, points in projection["projections"].items():
        for point in points:
            rows.add("projection_points", projection_id=projection["projection_ids"][method], method=method,
                     period=point["period"], term=point["word"], x=point["x"], y=point["y"], is_target=point["target"])


def collocation_rows(rows, path):
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        metadata = dict(db.execute("SELECT key,value FROM metadata"))
        if metadata.get("schema_version") != "1" or not metadata.get("fingerprint"):
            raise ValueError("unsupported collocation index")
        query = """SELECT a.period,a.target,a.context,p.sentences,t.sentences,v.sentences,a.sentences,
                   a.left_pairs,a.right_pairs,a.books,a.evidence
                   FROM associations a JOIN periods p ON p.period=a.period
                   JOIN vocabulary t ON t.period=a.period AND t.word=a.target
                   JOIN vocabulary v ON v.period=a.period AND v.word=a.context"""
        for period, target, context, total, tc, cc, both, left, right, books, evidence in db.execute(query):
            pmi = math.log2(both * total / (tc * cc))
            npmi = 1.0 if both == total else pmi / -math.log2(both / total)
            observed = (both, tc - both, cc - both, total - tc - cc + both)
            expected = (tc * cc / total, tc * (total - cc) / total,
                        (total - tc) * cc / total, (total - tc) * (total - cc) / total)
            ll = 2 * sum(o * math.log(o / e) for o, e in zip(observed, expected) if o and e)
            if both < tc * cc / total:
                ll = -ll
            passage = json.loads(evidence)
            rows.add("collocations", source_fingerprint=metadata["fingerprint"], period=period, target=target,
                     context=context, window_tokens=int(metadata["window"]), sentence_count=total,
                     target_sentence_count=tc, context_sentence_count=cc, cooccurrence_sentences=both,
                     left_pairs=left, right_pairs=right, books_containing=books, pmi=pmi, positive_pmi=max(0, pmi),
                     normalized_pmi=npmi, log_likelihood=ll, passage_id=passage.get("passage_id"), evidence_book_id=passage.get("book_id"),
                     evidence_text=passage.get("text"), original_start_byte=passage.get("original_start_byte"),
                     original_end_byte=passage.get("original_end_byte"))


def run_rows(rows, path):
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        rows.add("research_runs", run_id=event.get("run_id"), experiment_id=event.get("experiment_id"),
                 status=event.get("status"), started_at=event.get("started_at"), finished_at=event.get("finished_at"))


def statistics_rows(rows, root):
    """Stream the versioned full-statistics Parquet shards through DuckDB."""
    manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 2 or not manifest.get("dataset_fingerprint"):
        raise ValueError("unsupported statistics manifest")
    books_glob = str(root / "books" / "**" / "*.parquet")
    frequency_glob = str(root / "frequencies" / "**" / "*.parquet")
    with duckdb.connect() as db:
        db.execute(f"CREATE VIEW books AS SELECT * FROM read_parquet({literal(books_glob)}, hive_partitioning=true)")
        db.execute(f"CREATE VIEW frequencies AS SELECT * FROM read_parquet({literal(frequency_glob)}, hive_partitioning=true)")

        def stream(sql):
            cursor = db.execute(sql)
            names = [column[0] for column in cursor.description]
            while batch := cursor.fetchmany(8192):
                for row in batch:
                    yield dict(zip(names, row))

        for book in stream("SELECT * FROM books"):
            id_ = book["book_id"]
            rows.add("books", book_id=id_, title=book["title"], year=book["reported_year"],
                     split=book["split"], source_sha256=book["source_sha256"], tokens=book["token_count"])
            rows.add("documents", document_id=f"pg19:{id_}", book_id=id_,
                     source_sha256=book["source_sha256"], status="indexed")
        denominators = {}
        for period in stream("SELECT period, sum(token_count) tokens, count(*) books FROM books GROUP BY period"):
            denominators[period["period"]] = period["tokens"]
            rows.add("periods", **period)
            rows.add("corpus_statistics", **period)
        for term in stream("SELECT DISTINCT term FROM frequencies"):
            rows.add("vocabulary", term=term["term"], term_type="unigram")
        for frequency in stream("SELECT period, term, count, books_containing FROM frequencies"):
            tokens = denominators.get(frequency["period"])
            if tokens is None:
                raise ValueError("frequency period missing from book catalog")
            rows.add("word_frequencies", period=frequency["period"], term=frequency["term"],
                     raw_count=frequency["count"], books_containing=frequency["books_containing"],
                     eligible_tokens=tokens, per_million=frequency["count"] * 1_000_000 / tokens if tokens else None)
    return {"dataset_fingerprint": manifest["dataset_fingerprint"], "profile": manifest.get("profile"),
            "source": manifest.get("source"), "generated_at": manifest.get("generated_at")}


def concordance_rows(rows, path):
    """Import passages only when every indexed book matches the primary source."""
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        metadata = dict(db.execute("SELECT key,value FROM metadata"))
        if metadata.get("schema_version") != "1" or not metadata.get("fingerprint"):
            raise ValueError("unsupported concordance index")
        for book_id, checksum in db.execute("SELECT book_id,source_sha256 FROM books"):
            if not checksum or rows.book_hashes.get(book_id) != checksum:
                raise ValueError(f"concordance book checksum does not match: {book_id}")
        for pid, book_id, text, start, end in db.execute(
                "SELECT passage_id,book_id,text,original_start_byte,original_end_byte FROM passages"):
            rows.add("passages", passage_id=pid, document_id=f"pg19:{book_id}", book_id=book_id,
                     text=text, original_start_byte=start, original_end_byte=end)


def supplement_rows(rows, directory, fingerprint):
    """Import canonical Parquet tables for analyses absent from the primary source."""
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schema_version") != SCHEMA_VERSION or manifest.get("dataset_fingerprint") != fingerprint:
        raise ValueError("supplement schema or dataset fingerprint does not match")
    for table in manifest["tables"]:
        if table not in TABLES or table == "dataset_manifests" or rows.counts[table]:
            raise ValueError(f"supplement cannot replace table: {table}")
        path = directory / table / "data.parquet"
        with duckdb.connect() as db:
            cursor = db.execute(f"SELECT * FROM read_parquet({literal(path)})")
            names = [column[0] for column in cursor.description]
            if set(names) != {name for name, _ in columns(table)}:
                raise ValueError(f"supplement columns do not match {table}")
            while batch := cursor.fetchmany(8192):
                for values in batch:
                    rows.add(table, **dict(zip(names, values)))


def export(output, starter=None, semantic=None, models=None, projection=None, collocations=None, runs=None, statistics=None, supplement=None, concordance=None):
    if bool(starter) == bool(statistics):
        raise ValueError("select exactly one starter or statistics source")
    data = json.loads(starter.read_text(encoding="utf-8")) if starter else None
    dataset = data["dataset"] if data else None
    fingerprint = dataset["dataset_fingerprint"] if dataset else None
    if output.exists():
        raise ValueError(f"output already exists: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.name + ".part")
    temporary.mkdir()
    try:
        staging = temporary / "staging"
        staging.mkdir()
        with ExitStack() as stack:
            rows = Rows(staging, stack)
            if statistics:
                dataset = statistics_rows(rows, statistics)
                fingerprint = dataset["dataset_fingerprint"]
            else:
                starter_rows(rows, data, include_passages=not concordance)
            if concordance:
                concordance_rows(rows, concordance)
            if semantic:
                semantic_rows(rows, json.loads(semantic.read_text()), fingerprint)
            if models:
                model_rows(rows, models, fingerprint)
            if projection:
                projection_rows(rows, json.loads(projection.read_text()), fingerprint)
            if collocations:
                collocation_rows(rows, collocations)
            if runs:
                run_rows(rows, runs)
            if supplement:
                supplement_rows(rows, supplement, fingerprint)
            for table in TABLES:
                rows.add("dataset_manifests", dataset_fingerprint=fingerprint, schema_version=SCHEMA_VERSION,
                         profile=dataset.get("profile"), source=dataset.get("source"),
                         generated_at=dataset.get("generated_at"), table_name=table,
                         row_count=len(TABLES) if table == "dataset_manifests" else rows.counts[table],
                         availability="available" if table == "dataset_manifests" or rows.counts[table] else "unavailable")
        parquet = temporary / "parquet"
        parquet.mkdir()
        with duckdb.connect(str(temporary / "analytics.duckdb")) as db:
            for table, schema in TABLES.items():
                db.execute(f"CREATE TABLE {table} ({schema})")
                if rows.counts[table]:
                    mapping = ", ".join(f"{literal(name)}: {literal(type_)}" for name, type_ in columns(table))
                    source = literal(staging / f"{table}.jsonl")
                    db.execute(f"INSERT INTO {table} SELECT * FROM read_json({source}, columns={{{mapping}}}, format='newline_delimited')")
                target = parquet / table
                target.mkdir()
                if table in PARTITIONED and rows.counts[table]:
                    db.execute(f"COPY {table} TO {literal(target)} (FORMAT PARQUET, COMPRESSION ZSTD, PARTITION_BY(period))")
                else:
                    db.execute(f"COPY {table} TO {literal(target / 'data.parquet')} (FORMAT PARQUET, COMPRESSION ZSTD)")
        shutil.rmtree(staging)
        (temporary / "manifest.json").write_text(json.dumps({
            "schema_version": SCHEMA_VERSION, "dataset_fingerprint": fingerprint,
            "profile": dataset.get("profile"), "table_row_counts": rows.counts,
            "sources": {"starter": str(starter) if starter else None, "statistics": str(statistics) if statistics else None, "semantic": str(semantic) if semantic else None,
                        "models": str(models) if models else None, "projection": str(projection) if projection else None,
                        "collocations": str(collocations) if collocations else None, "runs": str(runs) if runs else None,
                        "supplement": str(supplement) if supplement else None,
                        "concordance": str(concordance) if concordance else None}
        }, indent=2) + "\n", encoding="utf-8")
        temporary.rename(output)
    except BaseException:
        shutil.rmtree(temporary, ignore_errors=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--starter", type=Path)
    source.add_argument("--statistics", type=Path, help="Versioned full-statistics artifact directory")
    parser.add_argument("--output", type=Path, default=ROOT / "data/exports/analytical")
    for option in ("semantic", "models", "projection", "collocations", "runs", "supplement", "concordance"):
        parser.add_argument(f"--{option}", type=Path)
    args = parser.parse_args()
    try:
        starter = args.starter if args.statistics else (args.starter or ROOT / "data/processed/starter.json")
        export(args.output, starter, args.semantic, args.models, args.projection, args.collocations, args.runs, args.statistics, args.supplement, args.concordance)
    except (ValueError, OSError, duckdb.Error, sqlite3.Error) as error:
        print(error, file=sys.stderr)
        return 2
    print(f"Analytical export installed at {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
