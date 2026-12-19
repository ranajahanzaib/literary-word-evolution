"""Apply an explicitly reviewed duplicate report to checksum-verified analysis inputs."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path


def apply_report(books: list[dict], path: Path, metadata_sha256: str) -> tuple[list[dict], list[dict], str]:
    raw = path.read_bytes()
    report = json.loads(raw)
    if report.get("schema_version") != 1 or report.get("metadata_sha256") != metadata_sha256:
        raise ValueError("duplicate report does not match the ingestion metadata")
    documents = {str(row["id"]): row for row in report["documents"]}
    eligible = {str(book["id"]): book for book in books}
    for identifier, book in eligible.items():
        if identifier not in documents or documents[identifier].get("sha256") != book["sha256"]:
            raise ValueError(f"duplicate report source checksum mismatch for book {identifier}")
    pairs = {frozenset(map(str, row["book_ids"])) for row in report["matches"]}
    suggestions = report["suggested_exclusions"]
    proposed = {str(row["book_id"]): row for row in suggestions}
    if len(proposed) != len(suggestions):
        raise ValueError("duplicate report contains repeated exclusions")
    exclusions = []
    for identifier, row in proposed.items():
        representative = str(row["representative_id"])
        if identifier == representative or frozenset((identifier, representative)) not in pairs:
            raise ValueError(f"unverified duplicate suggestion for book {identifier}")
        # Keep the book when the representative is outside the selected analysis.
        if identifier not in eligible or representative not in eligible:
            continue
        if representative in proposed:
            raise ValueError("duplicate suggestions must point to retained representatives")
        exclusions.append({"id": identifier, "reason": "reviewed duplicate edition",
                           "duplicate_of": representative, "sha256": eligible[identifier]["sha256"],
                           "similarity": row["similarity"]})
    removed = {row["id"] for row in exclusions}
    return [book for book in books if str(book["id"]) not in removed], exclusions, hashlib.sha256(raw).hexdigest()
