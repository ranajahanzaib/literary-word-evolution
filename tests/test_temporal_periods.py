import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from build_full_statistics import canonical_fingerprint  # noqa: E402
from temporal_periods import period_bounds, period_label


class TemporalPeriodTests(unittest.TestCase):
    def test_calendar_aligned_frequency_period_labels(self):
        self.assertEqual(period_label(1499, 1), "1499")
        self.assertEqual(period_label(1499, 10), "1490s")
        self.assertEqual(period_label(1500, 10), "1500s")
        self.assertEqual(period_label(1424, 25), "1400-1424")
        self.assertEqual(period_label(1425, 25), "1425-1449")
        self.assertEqual(period_label(1499, 50), "1450-1499")
        self.assertEqual(period_label(1500, 50), "1500-1549")
        self.assertEqual(period_label(1919, 100), "1900s")
        self.assertEqual(period_bounds(1919, 10), (1910, 1919))

    def test_period_width_and_year_validation(self):
        with self.assertRaises(ValueError):
            period_label(1500, 20)
        with self.assertRaises(ValueError):
            period_label(0, 10)

    def test_fingerprint_includes_frequency_period_configuration(self):
        records = [{"id": "1", "reported_year": 1500, "split": "train", "sha256": "abc"}]
        default = canonical_fingerprint("metadata", records, False, 100, 1400, 1919)
        self.assertNotEqual(default, canonical_fingerprint("metadata", records, False, 10, 1400, 1919))
        self.assertNotEqual(default, canonical_fingerprint("metadata", records, False, 100, 1500, 1919))


if __name__ == "__main__":
    unittest.main()
