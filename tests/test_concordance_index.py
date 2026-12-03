import hashlib
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


index_builder = load_module("concordance_index_builder", ROOT / "research/concordance/build.py")
search_cli = load_module("concordance_search_cli", ROOT / "research/concordance/search.py")


class ConcordanceIndexTests(unittest.TestCase):
    def test_word_phrase_prefix_and_case_sensitive_spans(self):
        text = "The king's word. King sees the crown."
        king_start = text.index("King")
        crown_start = text.index("crown")
        self.assertEqual(search_cli.matching_span(text, ["king"], "word", ["king"], False), (king_start, king_start + 4))
        self.assertEqual(search_cli.matching_span(text, ["king", "sees"], "phrase", ["king", "sees"], False), (king_start, king_start + len("King sees")))
        self.assertEqual(search_cli.matching_span(text, ["cro"], "prefix", ["cro"], False), (crown_start, crown_start + 5))
        self.assertIsNone(search_cli.matching_span(text, ["king"], "word", ["king"], True))
        self.assertEqual(search_cli.matching_span(text, ["king"], "word", ["King"], True), (king_start, king_start + 4))

    def test_sqlite_passages_postings_and_offsets_preserve_original_source(self):
        source = (
            "Preamble\r\n*** START OF TEST ***\r\n"
            "Élan sees <censored term> king. King sees Élan.\r\n"
            "*** END OF TEST ***\r\n"
        ).encode("utf-8")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source_path = root / "1.txt"
            source_path.write_bytes(source)
            digest = hashlib.sha256(source).hexdigest()
            db = index_builder.connect(root / "checkpoint.sqlite", "a" * 64, cache_mb=32)
            book = {
                "id": "1", "title": "Test", "reported_year": 1500, "period": "1500s",
                "split": "train", "source_url": "https://example.invalid/1", "sha256": digest,
                "path": source_path,
            }
            self.assertEqual(index_builder.add_book(db, book), 2)
            rows = db.execute(
                "SELECT passage_id,text,original_start_byte,original_end_byte FROM passages ORDER BY passage_pk"
            ).fetchall()
            self.assertEqual([row[1] for row in rows], ["Élan sees king.", "King sees Élan."])
            self.assertEqual(source[rows[0][2]:rows[0][3]].decode("utf-8"), "Élan sees <censored term> king.")
            self.assertEqual(source[rows[1][2]:rows[1][3]].decode("utf-8"), "King sees Élan.")
            self.assertEqual(db.execute("SELECT COUNT(*) FROM postings WHERE token='king'").fetchone()[0], 2)
            positions = json.loads(db.execute("SELECT positions_json FROM postings WHERE token='king' ORDER BY passage_pk LIMIT 1").fetchone()[0])
            self.assertEqual(positions, [2])
            self.assertEqual(index_builder.add_book(db, book), 0)
            db.close()


if __name__ == "__main__":
    unittest.main()
