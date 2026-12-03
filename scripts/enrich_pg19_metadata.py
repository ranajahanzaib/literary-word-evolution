#!/usr/bin/env python3
"""Join PG-19 identifiers to Project Gutenberg's machine-readable catalog."""
from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CATALOG_URLS = (
    "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
    "https://gutenberg.pglaf.org/cache/epub/feeds/pg_catalog.csv.gz",
)
PG19_METADATA_URL = "https://storage.googleapis.com/deepmind-gutenberg/metadata.csv"
DEFAULT_METADATA = ROOT / "data/raw/pg19/metadata.csv"
DEFAULT_CATALOG = ROOT / "data/raw/pg19/pg_catalog.csv.gz"
DEFAULT_OUTPUT = ROOT / "data/raw/pg19/bibliographic-metadata.json"


def read_pg19_ids(path: Path) -> list[str]:
    ids: list[str] = []
    seen: set[str] = set()
    with path.open(encoding="utf-8", newline="") as source:
        for line, row in enumerate(csv.reader(source), start=1):
            if len(row) < 4 or not row[0].isascii() or not row[0].isdigit():
                raise ValueError(f"invalid PG-19 metadata row {line}")
            if row[0] in seen:
                raise ValueError(f"duplicate PG-19 identifier {row[0]}")
            seen.add(row[0])
            ids.append(row[0])
    return ids


def ensure_pg19_metadata(path: Path) -> None:
    if path.exists():
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    request = urllib.request.Request(PG19_METADATA_URL, headers={"User-Agent": "LexiconAtlas/0.1 (open research corpus metadata)"})
    with urllib.request.urlopen(request, timeout=60) as response:
        temporary = path.with_suffix(path.suffix + ".part")
        with temporary.open("wb") as target:
            while block := response.read(1024 * 1024):
                target.write(block)
    try:
        read_pg19_ids(temporary)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    temporary.replace(path)


def download_catalog(path: Path) -> str:
    source_path = path.with_suffix(path.suffix + ".source.json")
    if path.exists():
        with path.open("rb") as source:
            gzip.GzipFile(fileobj=source).read(1)
        if source_path.exists():
            return json.loads(source_path.read_text(encoding="utf-8"))["source_url"]
        return "unknown source for pre-existing catalog file"
    errors = []
    for url in CATALOG_URLS:
        request = urllib.request.Request(url, headers={"User-Agent": "LexiconAtlas/0.1 (open research corpus metadata)"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                temporary = path.with_suffix(path.suffix + ".part")
                with temporary.open("wb") as target:
                    while block := response.read(1024 * 1024):
                        target.write(block)
                with temporary.open("rb") as source:
                    gzip.GzipFile(fileobj=source).read(1)
                temporary.replace(path)
                source_path.write_text(json.dumps({"source_url": url}) + "\n", encoding="utf-8")
                return url
        except (OSError, urllib.error.URLError, EOFError) as error:
            errors.append(f"{url}: {error}")
    raise RuntimeError("Project Gutenberg catalog download failed: " + "; ".join(errors))


def split_values(value: str) -> list[str]:
    return [item.strip() for item in value.split(";") if item.strip()]


def author_id(name: str) -> str:
    canonical = re.sub(r",\s*(?=(?:\d{3,4}|\?|-)?\d)[^,]*(?:,.*)?$", "", name)
    canonical = " ".join(canonical.casefold().split())
    return "author-" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def author_entries(value: str) -> list[dict[str, str]]:
    entries = []
    for item in split_values(value):
        match = re.fullmatch(r"(.*?)\s+\[([^\]]+)\]", item)
        name, catalog_role = (match.group(1).strip(), match.group(2).strip()) if match else (item, "author")
        role = catalog_role.casefold().replace(" ", "_")
        entries.append({"id": author_id(name), "name": name, "role": role, "catalog_role": catalog_role})
    return entries


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", type=Path, default=DEFAULT_METADATA)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    ensure_pg19_metadata(args.metadata)
    ids = read_pg19_ids(args.metadata)
    catalog_url = download_catalog(args.catalog)
    digest = hashlib.sha256(args.catalog.read_bytes()).hexdigest()
    catalog: dict[str, dict[str, str]] = {}
    with gzip.open(args.catalog, "rt", encoding="utf-8", newline="") as source:
        reader = csv.DictReader(source)
        required = {"Text#", "Type", "Issued", "Title", "Language", "Authors", "Subjects", "LoCC", "Bookshelves"}
        if reader.fieldnames is None or not required.issubset(reader.fieldnames):
            raise ValueError("Project Gutenberg catalog is missing required columns")
        for line, row in enumerate(reader, start=2):
            book_id = (row.get("Text#") or "").strip()
            if not book_id.isascii() or not book_id.isdigit():
                continue
            if book_id in catalog:
                raise ValueError(f"duplicate catalog identifier {book_id} at row {line}")
            catalog[book_id] = row

    records = []
    missing = []
    for book_id in ids:
        row = catalog.get(book_id)
        if row is None:
            missing.append(book_id)
            continue
        records.append({
            "id": book_id,
            "gutenberg_title": row["Title"].strip(),
            "gutenberg_issued": row["Issued"].strip() or None,
            "languages": split_values(row["Language"]),
            "author_entries": author_entries(row["Authors"]),
            "subjects": split_values(row["Subjects"]),
            "library_of_congress_classes": split_values(row["LoCC"]),
            "bookshelves": split_values(row["Bookshelves"]),
        })

    payload = {
        "schema_version": 1,
        "source": "Project Gutenberg machine-readable catalog",
        "source_url": catalog_url,
        "catalog_sha256": digest,
        "catalog_record_count": len(catalog),
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "date_note": "gutenberg_issued is the Project Gutenberg ebook release date, not an original print publication date.",
        "matched_record_count": len(records),
        "unmatched_pg19_ids": missing,
        "records": records,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(args.output.suffix + ".part")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(json.dumps({"output": str(args.output), "catalog_sha256": digest,
                      "matched": len(records), "unmatched": len(missing),
                      "catalog_records": len(catalog)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
