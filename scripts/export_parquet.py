"""Export observed starter frequencies as a provenance-rich Parquet table."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

import polars as pl

ROOT = Path(__file__).resolve().parents[1]
NORMALIZATION = "case-folded unigram and contiguous phrase counts from the versioned starter tokenizer"
DENOMINATOR = "eligible tokens in all sampled books assigned to the publication-century period"
METRIC = "raw occurrences per 1,000,000 eligible tokens"


def frequency_rows(starter: dict[str, Any], selected_periods: set[str] | None = None, selected_terms: set[str] | None = None) -> list[dict[str, Any]]:
    dataset = starter["dataset"]
    periods = starter["periods"]
    books = dataset["books"]
    year_ranges: dict[str, tuple[int | None, int | None]] = {}
    for period in periods:
        label = period["period"]
        years = [book["year"] for book in books if f"{book['year'] // 100 * 100}s" == label]
        year_ranges[label] = (min(years), max(years)) if years else (None, None)

    period_support = {period["period"]: period for period in periods}
    rows: list[dict[str, Any]] = []
    for term, analysis in starter["analyses"].items():
        if selected_terms is not None and term not in selected_terms:
            continue
        for period, counts in analysis["counts"].items():
            if selected_periods is not None and period not in selected_periods:
                continue
            denominator = period_support[period]["tokens"]
            year_start, year_end = year_ranges[period]
            rows.append({
                "term": term,
                "term_type": "phrase" if " " in term else "unigram",
                "period": period,
                "date_start_year": year_start,
                "date_end_year": year_end,
                "raw_count": counts["count"],
                "eligible_tokens": denominator,
                "token_weighted_per_million": counts["count"] / denominator * 1_000_000 if denominator else None,
                "books_containing": counts["books_containing"],
                "books_sampled": period_support[period]["books"],
                "dataset_name": dataset["name"],
                "dataset_profile": dataset["profile"],
                "dataset_source": dataset["source"],
                "dataset_revision": dataset.get("revision", ""),
                "sample_rule": dataset["sample_rule"],
                "date_note": dataset["date_note"],
                "dataset_fingerprint": dataset["dataset_fingerprint"],
                "metadata_sha256": dataset["metadata_sha256"],
                "dataset_generated_at": dataset["generated_at"],
                "normalization": NORMALIZATION,
                "frequency_denominator": DENOMINATOR,
                "metric_definition": METRIC,
                "source_url": "https://github.com/google-deepmind/pg19",
            })
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT / "data/processed/starter.json", help="Generated starter artifact")
    parser.add_argument("--output", type=Path, default=ROOT / "data/exports/word-period-frequencies.parquet", help="Parquet output path")
    parser.add_argument("--period", action="append", help="Restrict output to a represented period; repeat to select several")
    parser.add_argument("--term", action="append", help="Restrict output to an exact indexed unigram or phrase; repeat to select several")
    args = parser.parse_args()
    starter = json.loads(args.input.read_text(encoding="utf-8"))
    known_periods = {period["period"] for period in starter["periods"]}
    if args.period:
        invalid = set(args.period) - known_periods
        if invalid:
            parser.error(f"period(s) not present in the starter profile: {', '.join(sorted(invalid))}")
    rows = frequency_rows(starter, set(args.period) if args.period else None, set(args.term) if args.term else None)
    if not rows:
        parser.error("the selected filters produced no observed frequency rows")
    frame = pl.DataFrame(rows)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    frame.write_parquet(args.output, compression="zstd", statistics=True)
    print(f"Wrote {frame.height:,} observed term-period rows to {args.output}")
    print(f"Dataset fingerprint: {starter['dataset']['dataset_fingerprint']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
