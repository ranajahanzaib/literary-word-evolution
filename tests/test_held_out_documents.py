import unittest

from research.evaluation.held_out_documents import summarize


class HeldOutDocumentsTests(unittest.TestCase):
    def test_summary_withholds_statistics_below_support_threshold(self):
        result = summarize([0.01, 0.02, 0.03], minimum_support=4)
        self.assertEqual(result["count"], 3)
        self.assertEqual(result["status"], "below-reliability-threshold")
        self.assertIsNone(result["mean"])

    def test_summary_reports_observed_values_at_threshold(self):
        result = summarize([0.1, 0.2, 0.3, 0.4], minimum_support=4)
        self.assertEqual(result["count"], 4)
        self.assertEqual(result["status"], "supported")
        self.assertAlmostEqual(result["mean"], 0.25)
        self.assertEqual(result["minimum"], 0.1)
        self.assertEqual(result["maximum"], 0.4)


if __name__ == "__main__":
    unittest.main()
