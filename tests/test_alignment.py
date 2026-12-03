import unittest

import numpy as np
from scipy.linalg import orthogonal_procrustes


class AlignmentTests(unittest.TestCase):
    def test_procrustes_recovers_a_known_orthogonal_rotation(self):
        random = np.random.default_rng(17)
        reference = random.normal(size=(200, 24))
        rotation, _ = np.linalg.qr(random.normal(size=(24, 24)))
        source = reference @ rotation
        fitted, _ = orthogonal_procrustes(source, reference)
        np.testing.assert_allclose(source @ fitted, reference, atol=1e-10)


if __name__ == "__main__":
    unittest.main()
