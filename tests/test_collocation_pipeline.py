import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "research/collocations"))

from build import (  # noqa: E402
    STOPWORDS,
    association_metrics,
    load_book_checkpoint,
    save_book_checkpoint,
    scan_book,
)
from source_text import source_sentences


class CollocationPipelineTests(unittest.TestCase):
    def test_association_metrics_match_sentence_contingency(self):
        pmi, ppmi, npmi, log_likelihood = association_metrics(10, 20, 15, 100)
        self.assertAlmostEqual(pmi, 1.7369655941662063)
        self.assertEqual(ppmi, pmi)
        self.assertGreater(npmi, 0)
        self.assertGreater(log_likelihood, 0)

        negative_pmi, nonnegative, negative_npmi, negative_ll = association_metrics(1, 50, 50, 100)
        self.assertLess(negative_pmi, 0)
        self.assertEqual(nonnegative, 0)
        self.assertLess(negative_npmi, 0)
        self.assertLess(negative_ll, 0)

    def test_source_sentences_keep_utf8_offsets_with_crlf_and_placeholders(self):
        source = (
            "Preamble\r\n*** START OF TEST ***\r\n"
            "Élan sees <censored term> king.\r\n"
            "*** END OF TEST ***\r\n"
        )
        sentence, start, end = next(source_sentences(source))
        self.assertEqual(sentence, "Élan sees king.")
        source_bytes = source.encode("utf-8")
        self.assertEqual(start, source_bytes.index("Élan".encode("utf-8")))
        self.assertEqual(source_bytes[start:end].decode("utf-8"), "Élan sees <censored term> king.")

    def test_book_scan_counts_directional_pairs_and_traceable_evidence(self):
        source = (
            "Preamble\r\n*** START OF TEST ***\r\n"
            "Élan speaks with king and king sees dawn.\r\n"
            "*** END OF TEST ***\r\n"
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "book.txt"
            path.write_bytes(source.encode("utf-8"))
            book = {"id": "17", "title": "Test book", "reported_year": 1700,
                    "split": "train", "source_url": "https://example.org/17", "path": path}
            result = scan_book(book, ["king"], 2, STOPWORDS)

        self.assertEqual(result["sentence_count"], 1)
        self.assertEqual(result["target_sentences"]["king"], 1)
        self.assertEqual(result["cooccurrences"]["king"], {"speaks": 1, "sees": 1, "dawn": 1})
        evidence = result["evidence"]["king"]["speaks"]["left"][0]
        source_bytes = source.encode("utf-8")
        self.assertEqual(source_bytes[evidence["original_start_byte"]:evidence["original_end_byte"]].decode(),
                         evidence["text"])
        self.assertEqual(evidence["passage_id"],
                         f"pg19:17:{evidence['original_start_byte']}-{evidence['original_end_byte']}")

    def test_per_book_scan_checkpoints_validate_source_and_configuration(self):
        value = {"sentence_count": 2, "context_sentences": {"word": 2}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "17.json.gz"
            save_book_checkpoint(path, value, "source-hash", "configuration-hash")
            self.assertEqual(load_book_checkpoint(path, "source-hash", "configuration-hash"), value)
            self.assertIsNone(load_book_checkpoint(path, "changed-source", "configuration-hash"))
            self.assertIsNone(load_book_checkpoint(path, "source-hash", "changed-configuration"))


if __name__ == "__main__":
    unittest.main()
