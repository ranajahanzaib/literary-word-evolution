import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

from research.contextual_analysis.pipeline import cluster, encode, sample_book, validate_records


class ContextualPipelineTests(unittest.TestCase):
    def test_sampling_is_deterministic_and_preserves_source_ranges(self):
        text = "*** START OF BOOK ***\nThe king sat here.\nThe king went away.\nThe king came home.\n*** END OF BOOK ***\n"
        book = {"id": "12", "title": "Example", "year": 1750}
        first = sample_book(text, book, ["king"], 2, 17)
        self.assertEqual(first, sample_book(text, book, ["king"], 2, 17))
        self.assertEqual(len(first), 2)
        for row in first:
            self.assertEqual(row["text"][row["start"]:row["end"]], "king")
            source = text.encode()[row["original_start_byte"]:row["original_end_byte"]].decode()
            self.assertIn("king", source)

    def test_shared_clusters_support_annotations_and_withhold_sparse_periods(self):
        rows = [
            {"word": "bank", "period": period, "text": text, "book_id": str(i), "start": 4, "end": 8}
            for i, (period, text) in enumerate([
                ("1700s", "The bank held money and credit"),
                ("1800s", "The bank held money and loans"),
                ("1700s", "The bank stood by river water"),
                ("1800s", "The bank stood by river shore"),
            ])
        ]
        artifact = encode(rows, "tf-idf", metadata={"periods": ["1700s", "1800s", "1900s"]})
        result = cluster(artifact, 2, 17, 2, 2)
        word = result["words"]["bank"]
        self.assertEqual(len(word["clusters"]), 2)
        self.assertFalse(word["periods"][-1]["supported"])
        self.assertEqual(len(word["comparisons"]), 1)
        identifier = word["clusters"][0]["id"]
        annotated = cluster(artifact, 2, 17, 2, 2, {identifier: {"label": "Review", "note": "Checked"}})
        entry = next(c for c in annotated["words"]["bank"]["clusters"] if c["id"] == identifier)
        self.assertEqual(entry["label_source"], "human")
        self.assertEqual(entry["annotation"], "Checked")
        self.assertTrue(entry["passages"]["1700s"] or entry["passages"]["1800s"])

    def test_invalid_target_offsets_are_rejected(self):
        with self.assertRaises(ValueError):
            validate_records([{"word": "bank", "period": "1700s", "text": "river bank", "start": 0, "end": 4}])

    @unittest.skipUnless(importlib.util.find_spec("torch") and importlib.util.find_spec("transformers"),
                         "optional contextual dependencies are not installed")
    def test_local_transformer_encodes_target_subwords(self):
        from transformers import BertConfig, BertModel, BertTokenizerFast
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            vocab = root / "vocab.txt"
            vocab.write_text("\n".join(["[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]", "the", "king", "sat", "."]) + "\n")
            tokenizer = BertTokenizerFast(vocab_file=str(vocab))
            tokenizer.save_pretrained(root)
            model = BertModel(BertConfig(vocab_size=9, hidden_size=16, num_hidden_layers=1,
                                         num_attention_heads=2, intermediate_size=32))
            model.save_pretrained(root)
            rows = [{"word": "king", "period": "1700s", "text": "the king sat.", "start": 4, "end": 8}]
            result = encode(rows, "transformer", str(root), local_only=True)
            self.assertEqual(len(result["vectors"][0]), 16)
            self.assertEqual(result["configuration"]["backend"], "transformer")
            json.dumps(result, allow_nan=False)


if __name__ == "__main__":
    unittest.main()
