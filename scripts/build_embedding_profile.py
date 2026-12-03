#!/usr/bin/env python3
"""Create a training input profile from a complete full-corpus statistics artifact."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import polars as pl

ROOT = Path(__file__).resolve().parents[1]


def build(statistics: Path, output: Path) -> dict:
    if statistics.is_file() and statistics.name == "manifest.json":
        manifest_path = statistics
        statistics = statistics.parent
    else:
        manifest_path = statistics / "manifest.json"
        if not manifest_path.is_file() and statistics.is_dir():
            candidates = []
            for candidate in statistics.glob("full-corpus-*/manifest.json"):
                try:
                    metadata = json.loads(candidate.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if metadata.get("complete") is True:
                    candidates.append((metadata.get("generated_at", ""), candidate))
            if candidates:
                manifest_path = max(candidates, key=lambda item: item[0])[1]
                statistics = manifest_path.parent
    if not manifest_path.is_file():
        raise FileNotFoundError(f"statistics manifest not found: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("complete") is not True or manifest.get("profile") != "full-corpus":
        raise ValueError("full embedding training requires a complete full-corpus statistics artifact")
    parts = manifest.get("tables", {}).get("books", {}).get("parts", [])
    if not parts:
        raise ValueError("statistics artifact has no book table parts")
    paths = [statistics / "books" / name for name in parts]
    if any(not path.is_file() for path in paths):
        raise ValueError("statistics book table is incomplete")
    frame = pl.scan_parquet([str(path) for path in paths]).select(
        "book_id", "title", "reported_year", "split", "source_sha256", "token_count"
    ).sort(["reported_year", "book_id"]).collect(engine="streaming")
    expected = int(manifest["summary"]["eligible_book_count"])
    if frame.height != expected:
        raise ValueError(f"book table contains {frame.height} rows; expected {expected}")
    books = [{
        "id": str(row["book_id"]), "title": row["title"], "year": int(row["reported_year"]),
        "split": row["split"], "sha256": row["source_sha256"], "tokens": int(row["token_count"]),
    } for row in frame.iter_rows(named=True)]
    try:
        statistics_reference = str(statistics.resolve().relative_to(ROOT))
    except ValueError:
        statistics_reference = str(statistics.resolve())
    profile = {
        "dataset": {
            "name": manifest["dataset"], "profile": "full-corpus",
            "complete": True,
            "metadata_sha256": manifest["metadata_sha256"],
            "dataset_fingerprint": manifest["dataset_fingerprint"],
            "generated_at": manifest["generated_at"],
            "book_count": len(books),
            "token_count": sum(book["tokens"] for book in books),
            "frequency_period_width_years": manifest["configuration"]["period_width_years"],
            "statistics_artifact": statistics_reference,
            "books": books,
        },
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.name + ".part")
    temporary.write_text(json.dumps(profile, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(output)
    return {"output": str(output), "dataset_fingerprint": manifest["dataset_fingerprint"],
            "book_count": len(books), "token_count": profile["dataset"]["token_count"]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--statistics", type=Path, required=True,
                        help="complete full-statistics artifact directory")
    parser.add_argument("--output", type=Path, default=ROOT / "data/processed/full-embedding-profile.json")
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.statistics, args.output), indent=2))
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
