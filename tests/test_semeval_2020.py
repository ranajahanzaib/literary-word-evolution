import gzip
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from research.evaluation.semeval_2020 import corpus_contexts, jensen_shannon_divergence, read_scores


class SemEval2020Tests(unittest.TestCase):
    def test_jsd_is_bounded_and_symmetric(self):
        left, right = Counter(a=3, b=1), Counter(a=1, b=3)
        self.assertAlmostEqual(jensen_shannon_divergence(left, right), jensen_shannon_divergence(right, left))
        self.assertAlmostEqual(jensen_shannon_divergence(Counter(a=2), Counter(a=2)), 0.0)
        self.assertAlmostEqual(jensen_shannon_divergence(Counter(a=1), Counter(b=1)), 1.0)
        self.assertIsNone(jensen_shannon_divergence(Counter(), Counter(a=1)))

    def test_target_pos_token_is_matched_and_contexts_stay_in_sentence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "corpus.txt.gz"
            with gzip.open(path, "wt", encoding="utf-8") as corpus:
                corpus.write("river attack_nn tactic attack_vb\n")
                corpus.write("attack_nn river\n")
            contexts, occurrences = corpus_contexts(path, {"attack_nn"}, window=1)
        self.assertEqual(occurrences["attack_nn"], 2)
        self.assertEqual(contexts["attack_nn"], Counter({"river": 2, "tactic": 1}))

    def test_score_reader_rejects_duplicate_targets(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "scores.txt"
            path.write_text("word_nn 0.1\nword_nn 0.2\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "duplicate target"):
                read_scores(path)


if __name__ == "__main__":
    unittest.main()
