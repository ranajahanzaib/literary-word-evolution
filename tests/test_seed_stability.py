import unittest

from research.evaluation.seed_stability import summarize_seed_values


class SeedStabilityTests(unittest.TestCase):
    def test_reports_mean_and_sample_standard_deviation_across_seeds(self):
        summary = summarize_seed_values([0.2, 0.4, 0.6])
        self.assertEqual(summary["seed_count"], 3)
        self.assertAlmostEqual(summary["mean"], 0.4)
        self.assertAlmostEqual(summary["sample_sd"], 0.2)
        self.assertEqual((summary["minimum"], summary["maximum"]), (0.2, 0.6))

    def test_does_not_invent_spread_from_a_single_seed(self):
        summary = summarize_seed_values([0.2])
        self.assertIsNone(summary["sample_sd"])

    def test_empty_seed_results_are_explicitly_missing(self):
        summary = summarize_seed_values([])
        self.assertEqual(summary["seed_count"], 0)
        self.assertIsNone(summary["mean"])
        self.assertIsNone(summary["sample_sd"])


if __name__ == "__main__":
    unittest.main()
