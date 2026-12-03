"""Shared mapping between model periods and source century frequency bins."""
from __future__ import annotations


def period_definitions(training: dict) -> list[dict]:
    configured = training.get("embedding_periods")
    if configured:
        return [{"period": item["period"], "source_centuries": list(item["source_centuries"])}
                for item in configured]
    labels = sorted({run["period"] for run in training.get("runs", [])})
    definitions = []
    for label in labels:
        if label.endswith("s") and label[:-1].isdigit():
            starts = [int(label[:-1])]
        elif "-" in label:
            start, end = (int(value) for value in label.split("-", 1))
            starts = list(range(start // 100 * 100, end // 100 * 100 + 1, 100))
        else:
            raise ValueError(f"cannot map model period {label!r} to source century bins")
        definitions.append({"period": label, "source_centuries": starts})
    return definitions


def period_for_year(year: int, definitions: list[dict]) -> str:
    century = year // 100 * 100
    matches = [item["period"] for item in definitions if century in item["source_centuries"]]
    if len(matches) != 1:
        raise ValueError(f"publication year {year} maps to {len(matches)} model periods")
    return matches[0]


def aggregate_frequency(record: dict, period: str, definitions: list[dict]) -> dict:
    item = next((item for item in definitions if item["period"] == period), None)
    if item is None:
        raise ValueError(f"unknown model period {period!r}")
    source_centuries = set(item["source_centuries"])
    rows = []
    for label, counts in record.get("counts", {}).items():
        try:
            first_year = int(label[:-1]) if label.endswith("s") else int(label.split("-", 1)[0])
        except ValueError as error:
            raise ValueError(f"cannot map frequency period {label!r} to a source century") from error
        if first_year // 100 * 100 in source_centuries:
            rows.append(counts)
    return {"count": sum(row.get("count", 0) for row in rows),
            "books_containing": sum(row.get("books_containing", 0) for row in rows)}
