import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from research.projections import build as projections


class SharedProjectionTests(unittest.TestCase):
    def test_projection_ids_are_stable_and_input_sensitive(self):
        configuration = {"model": "fixture", "words": ["love", "time"]}
        first = projections.projection_id(configuration)
        self.assertEqual(first, projections.projection_id(configuration))
        self.assertNotEqual(first, projections.projection_id({**configuration, "words": ["love"]}))

    def test_build_caches_one_joint_pca_for_multiple_periods(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            model_root = root / "models"
            model_dir = model_root / "fixture"
            aligned = model_dir / "aligned"
            aligned.mkdir(parents=True)
            manifest = {"dataset_fingerprint": "fixture-fingerprint",
                        "diagnostics": [{"period": "1500s"}, {"period": "1600s"}]}
            (model_dir / "alignment-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            words = np.asarray(["love", "life", "world", "heart"], dtype="U8")
            vectors = [np.asarray([[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0]], dtype=np.float32),
                       np.asarray([[2, 0, 0], [0, 2, 0], [0, 0, 2], [1, 0, 1]], dtype=np.float32)]
            for period, matrix in zip(("1500s", "1600s"), vectors, strict=True):
                np.savez(aligned / f"{period}.npz", vocabulary=words, vectors=matrix)
            atlas = {"dataset_fingerprint": "fixture-fingerprint", "words": {
                "love": {"frequency": [{"count": 10}], "neighborhoods": [
                    {"period": "1500s", "neighbors": [{"word": "life"}]},
                    {"period": "1600s", "neighbors": [{"word": "heart"}]},
                ]},
            }}
            atlas_path = root / "atlas.json"
            atlas_path.write_text(json.dumps(atlas), encoding="utf-8")
            output = root / "cache"
            with patch.object(projections, "MODEL_ROOT", model_root), patch.object(projections, "ATLAS_PATH", atlas_path):
                first = projections.build("fixture", ["love"], 1, 1, ("pca",), output)
                cached = projections.build("fixture", ["love"], 1, 1, ("pca",), output)
                np.savez(aligned / "1500s.npz", vocabulary=words, vectors=vectors[0] * 2)
                changed = projections.build("fixture", ["love"], 1, 1, ("pca",), output)
            self.assertEqual(first["projection_id"], cached["projection_id"])
            self.assertEqual(first, cached)
            coordinates = first["projections"]["pca"]
            self.assertEqual(len(coordinates), 6)
            self.assertEqual({item["period"] for item in coordinates}, {"1500s", "1600s"})
            self.assertEqual(sum(item["target"] for item in coordinates), 2)
            self.assertTrue((output / f"{first['projection_id']}.json").is_file())
            self.assertNotEqual(first["projection_id"], changed["projection_id"])

    def test_pca_fixes_component_signs_and_normalizes_coordinates(self):
        points = np.asarray([[0, 0, 1], [1, 0, 0], [0, 1, 0], [1, 1, 1]], dtype=float)
        first = projections.normalize(projections.stable_pca(points))
        second = projections.normalize(projections.stable_pca(points))
        np.testing.assert_allclose(first, second)
        self.assertAlmostEqual(float(np.max(np.abs(first))), 1)


if __name__ == "__main__":
    unittest.main()
