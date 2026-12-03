import unittest

from research.evaluation.alignment_sensitivity import anchor_subset, summarize


class AlignmentSensitivityTests(unittest.TestCase):
    def test_anchor_subset_is_deterministic_and_without_replacement(self):
        anchors = [f"word{index}" for index in range(200)]
        first = anchor_subset(anchors, 0.8, 3)
        self.assertEqual(first, anchor_subset(anchors, 0.8, 3))
        self.assertEqual(len(first), 160)
        self.assertEqual(len(set(first)), 160)
        self.assertTrue(set(first).issubset(anchors))

    def test_summary_reports_observed_spread(self):
        result = summarize([0.1, 0.2, 0.3])
        self.assertEqual(result["count"], 3)
        self.assertEqual(result["minimum"], 0.1)
        self.assertEqual(result["maximum"], 0.3)
        self.assertAlmostEqual(result["mean"], 0.2)
        self.assertIsNotNone(result["sample_sd"])


if __name__ == "__main__":
    unittest.main()
