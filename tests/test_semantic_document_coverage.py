import unittest

from research.semantic_change.compute import has_minimum_document_coverage


class SemanticDocumentCoverageTests(unittest.TestCase):
    def test_requires_minimum_books_in_every_period(self):
        record = {"counts": {
            "1400s": {"books_containing": 2},
            "1500s": {"books_containing": 3},
            "1600s": {"books_containing": 1},
        }}
        self.assertFalse(has_minimum_document_coverage(record, ["1400s", "1500s", "1600s"], 2))
        record["counts"]["1600s"]["books_containing"] = 2
        self.assertTrue(has_minimum_document_coverage(record, ["1400s", "1500s", "1600s"], 2))

    def test_missing_period_support_is_not_treated_as_covered(self):
        record = {"counts": {"1400s": {"books_containing": 2}}}
        self.assertFalse(has_minimum_document_coverage(record, ["1400s", "1500s"], 1))


if __name__ == "__main__":
    unittest.main()
