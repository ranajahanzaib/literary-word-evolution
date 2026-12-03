import unittest

from research.evaluation.balanced_resampling import stratified_book_resample, summarize


class BalancedResamplingTests(unittest.TestCase):
    def test_book_bootstrap_is_deterministic_and_preserves_period_size(self):
        periods = {"1500s": ["a", "b", "c"], "1400s": ["d", "e"]}
        first = stratified_book_resample(periods, 4)
        self.assertEqual(first, stratified_book_resample(periods, 4))
        self.assertEqual(len(first["1500s"]), 3)
        self.assertEqual(len(first["1400s"]), 2)
        self.assertTrue(set(first["1500s"]).issubset(periods["1500s"]))
        self.assertTrue(set(first["1400s"]).issubset(periods["1400s"]))

    def test_resampling_summary_uses_empirical_quantiles(self):
        result = summarize([0.1, 0.2, 0.3, 0.4])
        self.assertEqual(result["count"], 4)
        self.assertEqual(result["status"], "supported")
        self.assertAlmostEqual(result["q10"], 0.13)
        self.assertAlmostEqual(result["q90"], 0.37)

    def test_low_replicate_support_withholds_summary(self):
        result = summarize([0.1, 0.2, 0.3, 0.4], minimum_support=8)
        self.assertEqual(result["count"], 4)
        self.assertEqual(result["status"], "below-reliability-threshold")
        self.assertIsNone(result["mean"])
        self.assertIsNone(result["q10"])


if __name__ == "__main__":
    unittest.main()
