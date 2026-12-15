from dataclasses import replace
import unittest

from scripts.external_corpus import (
    DateBasis, Denominator, Document, Frequency, require_same_corpus, validate_frequencies,
)
from scripts.external_corpus_example import ExampleAdapter


class ExternalCorpusTests(unittest.TestCase):
    def setUp(self):
        self.adapter = ExampleAdapter()
        self.manifest = self.adapter.manifest()

    def test_example_is_reproducible_and_counts_are_bound_to_period(self):
        self.assertEqual(self.manifest.fingerprint, ExampleAdapter().manifest().fingerprint)
        documents = list(self.adapter.iter_documents())
        rows = list(validate_frequencies(self.adapter.iter_frequencies()))
        self.assertEqual(len(documents), 2)
        self.assertEqual(sum(row.count for row in rows), 8)
        self.assertTrue(all(row.denominator == 8 for row in rows))
        self.assertEqual(next(row.count for row in rows if row.term == "sea"), 2)

    def test_manifest_changes_prevent_combining_sources(self):
        require_same_corpus(self.manifest, self.adapter.manifest())
        changes = [
            {"source_id": "another-source"}, {"revision": "2"},
            {"snapshot_sha256": "a" * 64}, {"date_basis": DateBasis.EDITION},
            {"sampling_frame": "Different sample"}, {"counting_method": "Different tokenizer"},
        ]
        for change in changes:
            with self.subTest(change=change), self.assertRaises(ValueError):
                require_same_corpus(self.manifest, replace(self.manifest, **change))

    def test_invalid_manifest_and_documents(self):
        with self.assertRaises(ValueError):
            replace(self.manifest, snapshot_sha256="missing")
        with self.assertRaises(ValueError):
            replace(self.manifest, license_reference="")
        with self.assertRaises(ValueError):
            Document("", "text", None, None, None)
        with self.assertRaises(ValueError):
            Document("id", "text", None, 0, None)

    def test_invalid_frequency_and_inconsistent_denominators(self):
        row = Frequency("sea", 1800, 1800, 2, 8, Denominator.TOKENS)
        for change in ({"count": -1}, {"denominator": 0}, {"count": 9}, {"end_year": 1799}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                replace(row, **change)
        with self.assertRaises(ValueError):
            list(validate_frequencies([row, row]))
        for other in (replace(row, term="calm", denominator=9),
                      replace(row, term="calm", denominator_kind=Denominator.DOCUMENTS)):
            with self.assertRaises(ValueError):
                list(validate_frequencies([row, other]))


if __name__ == "__main__":
    unittest.main()
