"""Run a versioned pipeline preset through the repository's Make targets."""

import argparse
from pathlib import Path
import shlex
import subprocess
import sys
import tomllib

ROOT = Path(__file__).resolve().parents[1]
TARGETS = {
    "data-sample", "train-sample", "semantic-sample", "distributional-sample",
    "data-full", "train-full",
}
VARIABLES = {"STARTER_ARGS", "FULL_STATISTICS_ARGS", "FULL_CONCORDANCE_ARGS", "FULL_TRAINING_ARGS"}


def load_pipeline(path: Path) -> dict:
    with path.open("rb") as source:
        config = tomllib.load(source)
    if set(config) - {"version", "description", "targets", "variables"}:
        raise ValueError("Unknown pipeline fields")
    if type(config.get("version")) is not int or config["version"] != 1:
        raise ValueError("Unsupported pipeline version")
    if not isinstance(config.get("description"), str) or not config["description"].strip():
        raise ValueError("A pipeline description is required")
    targets = config.get("targets")
    if not isinstance(targets, list) or not targets or any(
        not isinstance(target, str) or target not in TARGETS for target in targets
    ):
        raise ValueError("Pipeline targets must be a nonempty list of supported Make targets")
    variables = config.get("variables", {})
    if not isinstance(variables, dict) or any(
        key not in VARIABLES or not isinstance(value, str) for key, value in variables.items()
    ):
        raise ValueError("Pipeline variables must be supported Make variables with string values")
    return config


def commands(config: dict) -> list[list[str]]:
    assignments = [f"{key}={value}" for key, value in config.get("variables", {}).items()]
    return [["make", target, *assignments] for target in config["targets"]]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path, help="path to a versioned TOML pipeline preset")
    parser.add_argument("--dry-run", action="store_true", help="validate and print commands without running them")
    args = parser.parse_args()
    try:
        config = load_pipeline(args.config)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    for command in commands(config):
        print(shlex.join(command), flush=True)
        if not args.dry_run:
            try:
                result = subprocess.run(command, cwd=ROOT, check=False)
            except OSError as error:
                print(error, file=sys.stderr)
                return 1
            if result.returncode:
                return result.returncode if result.returncode > 0 else 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
