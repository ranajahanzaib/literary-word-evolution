import unittest

import numpy as np
from gensim.models import Word2Vec
from research.embeddings.backend import validate_gensim_dot_backend


class GensimNumericalBackendTests(unittest.TestCase):
    def test_compiled_embedding_backend_passes_negative_one_dot_guard(self):
        report = validate_gensim_dot_backend()
        self.assertEqual(report["negative_one_dot_product"], "passed")

    def test_negative_one_dot_product_is_not_replaced_by_zero(self):
        for skip_gram in (0, 1):
            for dimensions in (1, 4):
                model = Word2Vec(
                    vector_size=dimensions, min_count=1, hs=1, negative=0,
                    sg=skip_gram, workers=1, window=1,
                )
                model.build_vocab([["a", "b"]])
                model.wv.vectors[:] = 0
                model.wv.vectors[:, 0] = 1
                model.syn1[:] = 0
                zero_score = model.score([["a", "b"]], total_sentences=1)
                for magnitude in (0.5, 1.0, 2.0):
                    with self.subTest(skip_gram=skip_gram, dimensions=dimensions, dot=magnitude):
                        model.syn1[:, 0] = magnitude
                        positive_score = model.score([["a", "b"]], total_sentences=1)
                        model.syn1[:, 0] = -magnitude
                        negative_score = model.score([["a", "b"]], total_sentences=1)
                        np.testing.assert_allclose(negative_score, positive_score)
                        self.assertLess(negative_score[0], zero_score[0])


if __name__ == "__main__":
    unittest.main()
