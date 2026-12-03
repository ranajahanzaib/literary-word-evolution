import unittest
from collections import Counter

from research.semantic_change.distributional import context_counts_for_tokens, jensen_shannon_divergence, positive_pmi


class DistributionalTests(unittest.TestCase):
    def test_window_contexts_exclude_self_and_function_words(self):
        output = {}
        marginals = Counter()
        context_counts_for_tokens(["sea", "and", "ship"], {"sea"}, 2, output, marginals)
        self.assertEqual(output, {"sea": Counter({"ship": 1})})
        self.assertEqual(marginals, Counter({"ship": 1, "sea": 1}))

    def test_jsd_is_zero_for_identical_context_distributions(self):
        self.assertAlmostEqual(jensen_shannon_divergence({"sea": 4, "ship": 2}, {"sea": 2, "ship": 1}), 0.0)

    def test_jsd_is_one_for_disjoint_contexts(self):
        self.assertAlmostEqual(jensen_shannon_divergence({"sea": 3}, {"law": 7}), 1.0)

    def test_jsd_is_symmetric_and_bounded(self):
        left, right = {"sea": 3, "ship": 2}, {"sea": 1, "law": 4}
        score = jensen_shannon_divergence(left, right)
        self.assertAlmostEqual(score, jensen_shannon_divergence(right, left))
        self.assertGreaterEqual(score, 0.0)
        self.assertLessEqual(score, 1.0)

    def test_jsd_is_missing_when_either_period_has_no_context(self):
        self.assertIsNone(jensen_shannon_divergence({}, {"sea": 1}))

    def test_positive_pmi_is_nonnegative_and_uses_pair_marginals(self):
        self.assertEqual(positive_pmi(1, 10, 10, 100), 0.0)
        self.assertAlmostEqual(positive_pmi(4, 8, 10, 100), 2.321928094887362)


if __name__ == "__main__":
    unittest.main()
