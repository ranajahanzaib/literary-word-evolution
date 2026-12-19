import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from collections import Counter

import numpy as np

from research.evaluation.calibrated_drift import (
    author_period_counts, benjamini_hochberg, distribution, evaluate, held_out_prediction, permutation_test,
)


class CalibratedDriftTests(unittest.TestCase):
    def test_bh_monotonic_and_original_order(self):
        np.testing.assert_allclose(benjamini_hochberg([0.04, 0.001, 0.03, 0.8]),
                                   [0.0533333333333, 0.004, 0.0533333333333, 0.8])
        self.assertEqual(benjamini_hochberg([]), [])
        with self.assertRaises(ValueError):
            benjamini_hochberg([float("nan")])

    def test_context_does_not_cross_sentence_boundaries(self):
        rows = [{"author": "a", "period": "1700s", "sentences": [["red", "king"], ["blue", "sea"]]}]
        self.assertEqual(author_period_counts(rows, {"king"}, 2)[("king", "1700s", "a")], Counter(red=1))

    def test_permutation_is_reproducible_and_corrected(self):
        a = np.array([[1., 0.], [1., 0.]])
        b = np.array([[0., 1.], [0., 1.]])
        result = permutation_test(a, b, 99, 12)
        self.assertEqual(result, permutation_test(a, b, 99, 12))
        self.assertAlmostEqual(result["js_divergence"], 1)
        self.assertGreaterEqual(result["p_value"], .01)
        self.assertEqual(permutation_test(a, a, 99, 12)["p_value"], 1)

    def test_shared_authors_excluded_and_low_support_withheld(self):
        counts = {("king", p, a): Counter({token: 20})
                  for p, token, authors in [("1700s", "court", ["a", "b", "shared"]),
                                             ("1800s", "royal", ["c", "d", "shared"])]
                  for a in authors}
        result = evaluate(counts, ["1700s", "1800s"], 99, min_context=5)
        row = result["tests"][0]
        self.assertEqual(row["author_counts"], [2, 2])
        self.assertEqual(row["excluded_shared_authors"], 1)
        self.assertIsNotNone(row["q_value"])
        low = evaluate(counts, ["1700s", "1800s"], 9, min_authors=3, min_context=5)["tests"][0]
        self.assertEqual(low["status"], "insufficient-authors")
        self.assertIsNone(low["p_value"])

    def test_prediction_holds_out_all_periods_of_author(self):
        groups = {("1700s", "a"): Counter(court=20), ("1800s", "a"): Counter(sea=20),
                  ("1700s", "b"): Counter(court=20), ("1800s", "c"): Counter(sea=20)}
        result = held_out_prediction(groups, 1)
        self.assertEqual(result["balanced_accuracy"], 1)
        self.assertEqual(result["evaluated_author_periods"], 4)
        np.testing.assert_allclose(distribution(Counter(a=2, unseen=2), ["a"]), [.5, .5])

    def test_cli_help_and_context_workflow(self):
        from research.contexts.usage import encode, cluster, evaluate as evaluate_contexts
        rows = [{"word": "bank", "period": "1700s", "text": "river water shore"},
                {"word": "bank", "period": "1800s", "text": "river water coast"},
                {"word": "bank", "period": "1700s", "text": "money loan credit"},
                {"word": "bank", "period": "1800s", "text": "money loan finance"}]
        artifact = cluster(encode(rows, 100), 2, 17)
        self.assertEqual(len(artifact["clustering"]["words"]["bank"]), 2)
        self.assertGreater(evaluate_contexts(artifact)["words"]["bank"]["silhouette_cosine"], 0)
        with tempfile.TemporaryDirectory() as directory:
            source, output = Path(directory) / "in.jsonl", Path(directory) / "out.json"
            source.write_text("\n".join(json.dumps(row) for row in rows))
            subprocess.run([sys.executable, "-m", "research.cli", "contexts", "encode",
                            "--input", str(source), "--output", str(output)], check=True)
            self.assertEqual(json.loads(output.read_text())["method"], "tf-idf")


if __name__ == "__main__":
    unittest.main()
