import json
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch

import polars as pl

from scripts.build_embedding_profile import build
from research.embeddings import train as embedding_train


class BuildEmbeddingProfileTests(unittest.TestCase):
    def make_statistics(self, root: Path, complete: bool = True) -> Path:
        statistics = root / "full-corpus-fixture"
        (statistics / "books").mkdir(parents=True)
        pl.DataFrame({
            "book_id": ["10", "11"], "title": ["First", "Second"],
            "reported_year": [1490, 1500], "split": ["train", "validation"],
            "source_sha256": ["a" * 64, "b" * 64], "token_count": [120, 80],
        }).write_parquet(statistics / "books" / "part-00000.parquet")
        manifest = {
            "dataset": "PG-19", "profile": "full-corpus", "complete": complete,
            "dataset_fingerprint": "f" * 64, "metadata_sha256": "m" * 64,
            "generated_at": "2026-12-02T00:00:00Z",
            "configuration": {"period_width_years": 100},
            "summary": {"eligible_book_count": 2},
            "tables": {"books": {"parts": ["part-00000.parquet"]}},
        }
        (statistics / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        return statistics

    def test_builds_profile_bound_to_complete_statistics(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            statistics = self.make_statistics(root)
            output = root / "training.json"
            summary = build(statistics, output)
            profile = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(summary["book_count"], 2)
            self.assertEqual(profile["dataset"]["profile"], "full-corpus")
            self.assertTrue(profile["dataset"]["complete"])
            self.assertEqual(profile["dataset"]["token_count"], 200)
            self.assertEqual(profile["dataset"]["books"][0]["sha256"], "a" * 64)

    def test_rejects_partial_statistics(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            statistics = self.make_statistics(root, complete=False)
            with self.assertRaisesRegex(ValueError, "complete full-corpus"):
                build(statistics, root / "training.json")

    def test_training_resume_reuses_only_present_completed_models(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            dataset_path = root / "training.json"
            raw = root / "data" / "raw" / "pg19" / "train"
            raw.mkdir(parents=True)
            books = []
            for book_id, year in (("1", 1490), ("2", 1590)):
                (raw / f"{book_id}.txt").write_text(
                    "A word has a history. Words change in context.", encoding="utf-8"
                )
                books.append({"id": book_id, "year": year, "split": "train", "tokens": 20})
            dataset_path.write_text(json.dumps({"dataset": {
                "name": "PG-19", "profile": "starter", "metadata_sha256": "m" * 64,
                "dataset_fingerprint": "f" * 64, "books": books,
            }}), encoding="utf-8")

            class FakeVocabulary:
                def __len__(self):
                    return 6

            class FakeModel:
                def __init__(self, **_kwargs):
                    self.wv = FakeVocabulary()

                def save(self, path: str):
                    Path(path).write_text("model", encoding="utf-8")

            calls = []

            def model_factory(**kwargs):
                calls.append(kwargs)
                return FakeModel(**kwargs)

            config = Namespace(
                dimensions=8, window=2, min_count=1, negative=2, sample=0.0,
                epochs=1, workers=1, seed=17, bucket=1000,
                period_strategy="century", minimum_period_books=1,
                minimum_period_tokens=1, max_vocab_size=100, resume=False,
            )
            with patch.object(embedding_train, "ROOT", root), \
                 patch.object(embedding_train, "DATASET", dataset_path), \
                 patch.object(embedding_train, "OUT", root / "models"), \
                 patch.object(embedding_train, "CORPUS_DIR", root / "sentences"), \
                 patch.object(embedding_train, "validate_gensim_dot_backend", return_value="backend"), \
                 patch.object(embedding_train, "Word2Vec", side_effect=model_factory), \
                 patch.object(embedding_train, "FastText", side_effect=model_factory):
                first = embedding_train.train(config)
                self.assertEqual(first["training_status"], "complete")
                self.assertEqual(first["completed_runs"], 6)
                (root / "models" / "word2vec-skipgram" / "1400-1499.model").unlink()
                config.resume = True
                second = embedding_train.train(config)

            self.assertEqual(len(calls), 7)
            self.assertEqual(second["training_status"], "complete")
            self.assertEqual(second["completed_runs"], 6)


if __name__ == "__main__":
    unittest.main()
