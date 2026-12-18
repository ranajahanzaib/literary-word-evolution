import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import duckdb
import polars as pl

from scripts.analytical_schema import TABLES
from scripts.export_analytical import export, period_contains
from scripts.query_analytical import query


class AnalyticalExportTests(unittest.TestCase):
    def starter(self, root):
        data = {
            "dataset": {"dataset_fingerprint": "test", "profile": "starter", "frequency_period_width_years": 10,
                        "books": [{"id": "1", "title": "Book", "year": 1813, "tokens": 100,
                                   "authors": [{"id": "a", "name": "Author", "role": "author"}]}]},
            "periods": [{"period": "1810s", "tokens": 100, "books": 1}],
            "analyses": {"king": {"counts": {"1810s": {"count": 2, "books_containing": 1}},
                                  "passages": [{"passage_id": "pg19:1:0-4", "book_id": "1",
                                                "text": "king", "original_start_byte": 0, "original_end_byte": 4}]}},
            "document_counts": {"king": [2]},
        }
        path = root / "starter.json"
        path.write_text(json.dumps(data))
        return path

    def test_export_and_read_only_queries(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / "export"
            export(out, self.starter(root))
            db = out / "analytics.duckdb"
            self.assertEqual(query(db, "SELECT raw_count, per_million FROM word_frequencies"),
                             [{"raw_count": 2, "per_million": 20000.0}])
            self.assertEqual(query(db, "SELECT vocabulary_size FROM author_statistics"), [{"vocabulary_size": 1}])
            self.assertEqual(query(db, "SELECT availability FROM dataset_manifests WHERE table_name='context_clusters'"),
                             [{"availability": "unavailable"}])
            self.assertEqual(len(list((out / "parquet").iterdir())), len(TABLES))
            with duckdb.connect() as conn:
                self.assertEqual(conn.execute(f"SELECT period FROM read_parquet('{out}/parquet/word_frequencies/**/*.parquet', hive_partitioning=true)").fetchone()[0], "1810s")
            for sql in ["DELETE FROM books", "SELECT 1; SELECT 2", "SELECT * FROM read_csv('/etc/passwd')"]:
                with self.assertRaises((ValueError, duckdb.Error)):
                    query(db, sql)
            with self.assertRaises(ValueError):
                export(out, root / "starter.json")

    def test_statistics_source_and_fingerprint_rejection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stats = root / "stats"
            (stats / "books").mkdir(parents=True)
            (stats / "frequencies").mkdir()
            pl.DataFrame([{"book_id": "1", "title": "Book", "reported_year": 1813, "period": "1810s",
                           "split": "train", "source_sha256": "hash", "token_count": 100}]).write_parquet(stats / "books" / "part.parquet")
            pl.DataFrame([{"period": "1810s", "term": "king", "count": 2,
                           "books_containing": 1}]).write_parquet(stats / "frequencies" / "part.parquet")
            (stats / "manifest.json").write_text(json.dumps({"schema_version": 2, "dataset_fingerprint": "test",
                                                             "profile": "partial-corpus"}))
            export(root / "out", statistics=stats)
            self.assertEqual(query(root / "out/analytics.duckdb", "SELECT term, raw_count FROM word_frequencies"),
                             [{"term": "king", "raw_count": 2}])
            bad = root / "semantic.json"
            bad.write_text(json.dumps({"dataset_fingerprint": "different"}))
            with self.assertRaises(ValueError):
                export(root / "bad", statistics=stats, semantic=bad)
            self.assertFalse((root / "bad").exists())
            self.assertFalse((root / "bad.part").exists())

    def test_concordance_and_supplement_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            starter = self.starter(root)
            data = json.loads(starter.read_text())
            data["dataset"]["books"][0]["sha256"] = "hash"
            starter.write_text(json.dumps(data))
            index = root / "concordance.sqlite"
            with sqlite3.connect(index) as db:
                db.executescript("""
                    CREATE TABLE metadata (key TEXT, value TEXT);
                    INSERT INTO metadata VALUES ('schema_version','1'),('fingerprint','index');
                    CREATE TABLE books (book_id TEXT, source_sha256 TEXT);
                    INSERT INTO books VALUES ('1','hash');
                    CREATE TABLE passages (passage_id TEXT, book_id TEXT, text TEXT,
                                           original_start_byte INTEGER, original_end_byte INTEGER);
                    INSERT INTO passages VALUES ('pg19:1:5-9','1','king',5,9);
                """)
            supplement = root / "supplement"
            (supplement / "context_clusters").mkdir(parents=True)
            (supplement / "manifest.json").write_text(json.dumps({
                "schema_version": 1, "dataset_fingerprint": "test", "tables": ["context_clusters"]}))
            with duckdb.connect() as db:
                schema = TABLES["context_clusters"]
                db.execute(f"CREATE TABLE clusters ({schema})")
                db.execute("INSERT INTO clusters (dataset_fingerprint,target,label) VALUES ('test','king','royalty')")
                db.execute(f"COPY clusters TO '{supplement}/context_clusters/data.parquet' (FORMAT PARQUET)")
            export(root / "out", starter, concordance=index, supplement=supplement)
            db = root / "out/analytics.duckdb"
            self.assertEqual(query(db, "SELECT passage_id FROM passages"), [{"passage_id": "pg19:1:5-9"}])
            self.assertEqual(query(db, "SELECT label FROM context_clusters"), [{"label": "royalty"}])
            with sqlite3.connect(index) as conn:
                conn.execute("UPDATE books SET source_sha256='wrong'")
            with self.assertRaises(ValueError):
                export(root / "bad", starter, concordance=index)

    def test_period_width(self):
        self.assertTrue(period_contains("1810s", 1813, 10))
        self.assertFalse(period_contains("1810s", 1820, 10))


if __name__ == "__main__":
    unittest.main()
