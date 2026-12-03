import unittest

from scripts.export_parquet import frequency_rows


class ParquetExportTests(unittest.TestCase):
    def setUp(self):
        self.starter = {
            "dataset": {
                "name": "fixture", "profile": "test", "source": "fixture-source",
                "revision": "fixture-revision", "sample_rule": "two books",
                "date_note": "reported years", "dataset_fingerprint": "abc123",
                "metadata_sha256": "def456", "generated_at": "2026-01-02T00:00:00Z",
                "books": [{"year": 1450}, {"year": 1490}, {"year": 1530}],
            },
            "periods": [
                {"period": "1400s", "tokens": 200, "books": 2},
                {"period": "1500s", "tokens": 100, "books": 1},
            ],
            "analyses": {
                "word": {"counts": {"1400s": {"count": 4, "books_containing": 2}}, "passages": []},
                "multi word": {"counts": {"1500s": {"count": 1, "books_containing": 1}}, "passages": []},
            },
        }

    def test_rows_preserve_counts_denominators_provenance_and_dates(self):
        rows = frequency_rows(self.starter)
        self.assertEqual(len(rows), 2)
        unigram = rows[0]
        self.assertEqual(unigram["term_type"], "unigram")
        self.assertEqual(unigram["token_weighted_per_million"], 20_000)
        self.assertEqual(unigram["date_start_year"], 1450)
        self.assertEqual(unigram["date_end_year"], 1490)
        self.assertEqual(unigram["books_sampled"], 2)
        self.assertEqual(unigram["dataset_fingerprint"], "abc123")
        self.assertIn("occurrences per 1,000,000", unigram["metric_definition"])
        self.assertEqual(rows[1]["term_type"], "phrase")

    def test_period_and_exact_term_filters_compose(self):
        rows = frequency_rows(self.starter, {"1500s"}, {"multi word"})
        self.assertEqual([(row["term"], row["period"]) for row in rows], [("multi word", "1500s")])


if __name__ == "__main__":
    unittest.main()
