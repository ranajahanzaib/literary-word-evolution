import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "research/collocations"))
from build_index import build_index, scan_book  # noqa: E402


class CollocationIndexTests(unittest.TestCase):
    def fixture(self, root, complete=True):
        raw = root / "raw"
        (raw / "train").mkdir(parents=True)
        records = {}
        for id_, year, text in [
            ("1", 1801, "King sees dawn. Dawn sees king. King sees dawn."),
            ("2", 1810, "King sees dawn."),
            ("3", 1901, "King meets winter."),
        ]:
            path = raw / "train" / f"{id_}.txt"
            path.write_text(text, encoding="utf-8")
            records[id_] = {"status": "downloaded", "reported_year": year, "split": "train",
                            "title": f"Book {id_}", "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
        manifest = root / "manifest.json"
        manifest.write_text(json.dumps({"summary": {"complete": complete}, "metadata": {"sha256": "metadata"},
                                        "records": records}), encoding="utf-8")
        return manifest, raw

    def test_all_targets_directional_counts_support_and_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest, raw = self.fixture(root)
            output = root / "index.sqlite"
            result = build_index(manifest, raw, output, window=2)
            self.assertEqual(result["profile"], "full-corpus")
            with sqlite3.connect(output) as db:
                row = db.execute("""SELECT sentences,left_pairs,right_pairs,books,evidence FROM associations
                                    WHERE period='1800s' AND target='king' AND context='dawn'""").fetchone()
                self.assertEqual(row[:4], (4, 1, 3, 2))
                evidence = json.loads(row[4])
                original = (raw / "train" / f"{evidence['book_id']}.txt").read_bytes()
                self.assertIn(b"king", original[evidence["original_start_byte"]:evidence["original_end_byte"]].lower())
                self.assertEqual(db.execute("SELECT sentences FROM vocabulary WHERE period='1800s' AND word='king'").fetchone()[0], 4)
                self.assertIsNotNone(db.execute("SELECT 1 FROM associations WHERE target='winter' AND context='king'").fetchone())

    def test_partial_and_invalid_sources_are_not_published(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest, raw = self.fixture(root, complete=False)
            output = root / "index.sqlite"
            with self.assertRaises(ValueError):
                build_index(manifest, raw, output)
            self.assertFalse(output.exists())
            result = build_index(manifest, raw, output, allow_incomplete=True)
            self.assertEqual(result["profile"], "partial-corpus")
            original = output.read_bytes()
            (raw / "train" / "1.txt").write_text("changed", encoding="utf-8")
            with self.assertRaises(ValueError):
                build_index(manifest, raw, output, allow_incomplete=True)
            self.assertEqual(output.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
