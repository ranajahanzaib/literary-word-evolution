import unittest

from research.evaluation.split_half import partition_sentence_indices, summarize


class SplitHalfTests(unittest.TestCase):
    def test_partition_is_reproducible_disjoint_and_balanced(self):
        for count in range(1, 32):
            first_a, first_b = partition_sentence_indices("book-42", count, 3)
            second_a, second_b = partition_sentence_indices("book-42", count, 3)
            self.assertEqual(first_a, second_a)
            self.assertEqual(first_b, second_b)
            self.assertFalse(first_a & first_b)
            self.assertEqual(first_a | first_b, set(range(count)))
            self.assertLessEqual(abs(len(first_a) - len(first_b)), 1)

    def test_repetitions_produce_different_assignments(self):
        first_a, _ = partition_sentence_indices("book-42", 30, 1)
        second_a, _ = partition_sentence_indices("book-42", 30, 2)
        self.assertNotEqual(first_a, second_a)

    def test_summary_reports_sample_spread(self):
        result = summarize([0.1, 0.2, 0.3])
        self.assertEqual(result["count"], 3)
        self.assertAlmostEqual(result["mean"], 0.2)
        self.assertGreater(result["sample_sd"], 0)


if __name__ == "__main__":
    unittest.main()
