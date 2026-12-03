#!/usr/bin/env python3
"""Run one local pipeline command and append its real execution state to a journal."""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JOURNAL = ROOT / "data/manifests/research-runs.jsonl"


def append_event(event: dict) -> None:
    JOURNAL.parent.mkdir(parents=True, exist_ok=True)
    with JOURNAL.open("a", encoding="utf-8") as output:
        fcntl.flock(output.fileno(), fcntl.LOCK_EX)
        output.write(json.dumps(event, separators=(",", ":"), ensure_ascii=False) + "\n")
        output.flush()
        os.fsync(output.fileno())
        fcntl.flock(output.fileno(), fcntl.LOCK_UN)


def timestamp() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("experiment_id", help="stable pipeline identifier")
    parser.add_argument("--label", required=True, help="human-readable pipeline label")
    raw_arguments = sys.argv[1:]
    if "--" not in raw_arguments:
        parser.error("provide a command after --")
    separator = raw_arguments.index("--")
    args = parser.parse_args(raw_arguments[:separator])
    command = raw_arguments[separator + 1:]
    if not command:
        parser.error("provide a command after --")

    run_id = str(uuid.uuid4())
    started_at = timestamp()
    base = {
        "run_id": run_id,
        "experiment_id": args.experiment_id,
        "label": args.label,
        "command": command,
        "started_at": started_at,
    }
    append_event({**base, "event": "started", "status": "running", "pid": os.getpid()})
    print(f"[research run {run_id}] started: {args.label}", flush=True)
    try:
        result = subprocess.run(command, cwd=ROOT, check=False)
        status = "completed" if result.returncode == 0 else "failed"
        append_event({**base, "event": "finished", "status": status, "ended_at": timestamp(), "exit_code": result.returncode})
        print(f"[research run {run_id}] {status} (exit {result.returncode})", flush=True)
        return result.returncode
    except KeyboardInterrupt:
        append_event({**base, "event": "finished", "status": "interrupted", "ended_at": timestamp(), "exit_code": 130})
        return 130
    except OSError as error:
        append_event({**base, "event": "finished", "status": "failed", "ended_at": timestamp(), "exit_code": 127, "error": str(error)})
        print(f"could not launch pipeline command: {error}", file=sys.stderr)
        return 127


if __name__ == "__main__":
    raise SystemExit(main())
