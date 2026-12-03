import unittest

from research.evaluation.period_size_sensitivity import include_sentence, summarize


class PeriodSizeSensitivityTests(unittest.TestCase):
    def test_sentence_subsamples_are_deterministic_and_nested(self):
        samples = [
            [include_sentence("book-1", index, fraction, 2) for index in range(1000)]
            for fraction in (0.25, 0.5, 0.75)
        ]
        self.assertEqual(samples, [
            [include_sentence("book-1", index, fraction, 2) for index in range(1000)]
            for fraction in (0.25, 0.5, 0.75)
        ])
        for lower, upper in zip(samples, samples[1:]):
            self.assertTrue(all(not left or right for left, right in zip(lower, upper)))
        self.assertLess(sum(samples[0]), sum(samples[1]))
        self.assertLess(sum(samples[1]), sum(samples[2]))

    def test_period_size_summaries_withhold_insufficient_repetitions(self):
        self.assertEqual(summarize([0.1, 0.2], minimum_support=3)["status"], "below-reliability-threshold")
        self.assertEqual(summarize([0.1, 0.2, 0.3], minimum_support=3)["status"], "supported")


if __name__ == "__main__":
    unittest.main()
