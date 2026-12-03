import unittest

from research.embeddings.periods import aggregate_frequency, period_definitions, period_for_year


class EmbeddingPeriodsTest(unittest.TestCase):
    def test_adaptive_definitions_map_source_centuries_and_aggregate_counts(self):
        definitions = period_definitions({"embedding_periods": [
            {"period": "1400-1599", "source_centuries": [1400, 1500]},
            {"period": "1600-1699", "source_centuries": [1600]},
        ]})
        self.assertEqual(period_for_year(1512, definitions), "1400-1599")
        record = {"counts": {"1400s": {"count": 4, "books_containing": 2},
                             "1500s": {"count": 8, "books_containing": 3}}}
        self.assertEqual(aggregate_frequency(record, "1400-1599", definitions),
                         {"count": 12, "books_containing": 5})

    def test_legacy_century_manifests_remain_supported(self):
        definitions = period_definitions({"runs": [
            {"period": "1500s", "model": "word2vec-skipgram"},
            {"period": "1400s", "model": "word2vec-skipgram"},
        ]})
        self.assertEqual([item["period"] for item in definitions], ["1400s", "1500s"])
        self.assertEqual(period_for_year(1599, definitions), "1500s")

    def test_model_period_aggregates_finer_frequency_bins(self):
        definitions = [{"period": "1400-1599", "source_centuries": [1400, 1500]}]
        record = {"counts": {"1400-1424": {"count": 2, "books_containing": 1},
                             "1470s": {"count": 3, "books_containing": 2},
                             "1512": {"count": 4, "books_containing": 3},
                             "1600-1624": {"count": 8, "books_containing": 4}}}
        self.assertEqual(aggregate_frequency(record, "1400-1599", definitions),
                         {"count": 9, "books_containing": 6})

    def test_overlapping_or_missing_period_years_fail_loudly(self):
        definitions = [{"period": "a", "source_centuries": [1400]},
                       {"period": "b", "source_centuries": [1400]}]
        with self.assertRaises(ValueError):
            period_for_year(1450, definitions)


if __name__ == "__main__":
    unittest.main()
