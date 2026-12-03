import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import run_experiment


class ExperimentRunnerTests(unittest.TestCase):
    def run_command(self, exit_code: int) -> tuple[int, list[dict]]:
        with tempfile.TemporaryDirectory() as directory:
            journal = Path(directory) / "runs.jsonl"
            command = [sys.executable, "-c", f"raise SystemExit({exit_code})"]
            arguments = ["run_experiment.py", "test-command", "--label", "Test command", "--", *command]
            output = io.StringIO()
            with patch.object(run_experiment, "JOURNAL", journal), patch.object(sys, "argv", arguments):
                with contextlib.redirect_stdout(output):
                    result = run_experiment.main()
            events = [json.loads(line) for line in journal.read_text(encoding="utf-8").splitlines()]
            return result, events

    def test_runner_records_started_and_completed_events(self):
        result, events = self.run_command(0)
        self.assertEqual(result, 0)
        self.assertEqual([event["status"] for event in events], ["running", "completed"])
        self.assertEqual(events[0]["run_id"], events[1]["run_id"])
        self.assertEqual(events[1]["exit_code"], 0)

    def test_runner_records_nonzero_exit_as_failed(self):
        result, events = self.run_command(7)
        self.assertEqual(result, 7)
        self.assertEqual(events[-1]["status"], "failed")
        self.assertEqual(events[-1]["exit_code"], 7)


if __name__ == "__main__":
    unittest.main()
