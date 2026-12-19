"""Unified research command entrypoint. Pass --help after any command for its options."""
from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
COMMANDS = {
    ("embeddings", "train"): ("script", "research/embeddings/train.py"),
    ("embeddings", "align"): ("script", "research/alignment/align.py"),
    ("embeddings", "evaluate"): ("script", "research/evaluation/seed_stability.py"),
    ("semantic-change", "compute"): ("script", "research/semantic_change/compute.py"),
    ("semantic-change", "validate"): ("script", "research/evaluation/calibrated_drift.py"),
    ("projections", "build"): ("script", "research/projections/build.py"),
    **{("contexts", action): ("module", "research.contextual_analysis.pipeline") for action in ("encode", "cluster", "evaluate")},
}


def main() -> int:
    args = sys.argv[1:]
    parser = argparse.ArgumentParser(description=__doc__, epilog="Commands: " + ", ".join(" ".join(key) for key in COMMANDS))
    if not args or args[0] in ("-h", "--help"):
        parser.print_help()
        return 0
    key = tuple(args[:2])
    if key not in COMMANDS:
        parser.error("unknown command; use --help for available commands")
    kind, target = COMMANDS[key]
    command = [sys.executable, str(ROOT / target)] if kind == "script" else [sys.executable, "-m", target, key[1]]
    return subprocess.call([*command, *args[2:]], cwd=ROOT)


if __name__ == "__main__":
    sys.exit(main())
