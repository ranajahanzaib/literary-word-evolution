import contextlib
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from scripts import run_pipeline

ROOT = Path(__file__).resolve().parents[1]


class PipelineConfigTests(unittest.TestCase):
    def test_all_published_presets_load(self):
        presets = {
            "starter.toml": ["data-sample", "train-sample", "semantic-sample", "distributional-sample"],
            "full-corpus.toml": ["data-full"],
            "full-training.toml": ["train-full"],
        }
        for name, targets in presets.items():
            with self.subTest(name=name):
                config = run_pipeline.load_pipeline(ROOT / "configs" / name)
                self.assertEqual(config["targets"], targets)
                self.assertEqual([command[1] for command in run_pipeline.commands(config)], targets)

    def test_invalid_configs_are_rejected(self):
        valid = 'version = 1\ndescription = "Test"\ntargets = ["data-sample"]\n'
        invalid = [
            valid.replace("version = 1", "version = 2"),
            valid.replace('["data-sample"]', '[]'),
            valid.replace('["data-sample"]', '["unknown"]'),
            valid + '[variables]\nUNKNOWN = "value"\n',
            valid + '[variables]\nSTARTER_ARGS = 3\n',
            valid + 'extra = true\n',
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "pipeline.toml"
            for content in invalid:
                with self.subTest(content=content):
                    path.write_text(content, encoding="utf-8")
                    with self.assertRaises(ValueError):
                        run_pipeline.load_pipeline(path)

    def test_failure_stops_later_stages(self):
        args = ["run_pipeline.py", str(ROOT / "configs/starter.toml")]
        with patch.object(sys, "argv", args), patch.object(run_pipeline.subprocess, "run",
                side_effect=[subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 7)]) as run:
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(run_pipeline.main(), 7)
            self.assertEqual(run.call_count, 2)
            self.assertEqual(run.call_args.kwargs["cwd"], ROOT)

    def test_dry_run_does_not_execute(self):
        args = ["run_pipeline.py", str(ROOT / "configs/full-training.toml"), "--dry-run"]
        with patch.object(sys, "argv", args), patch.object(run_pipeline.subprocess, "run") as run:
            with contextlib.redirect_stdout(io.StringIO()) as output:
                self.assertEqual(run_pipeline.main(), 0)
            run.assert_not_called()
            self.assertIn("FULL_TRAINING_ARGS=", output.getvalue())


if __name__ == "__main__":
    unittest.main()
