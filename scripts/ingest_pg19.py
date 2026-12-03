#!/usr/bin/env python3
"""Resumably acquire every PG-19 text object listed in the official metadata CSV.

Raw source objects remain immutable. Each object is fetched by the Rust downloader,
which verifies the current GCS revision and resumes interrupted transfers. This command
produces a raw-ingestion manifest; it does not build analytical indexes or model artifacts.
"""
from __future__ import annotations

import argparse
import codecs
import concurrent.futures
import csv
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
METADATA_URL = "https://storage.googleapis.com/deepmind-gutenberg/metadata.csv"
SOURCE_BASE = "https://storage.googleapis.com/deepmind-gutenberg"


def parse_rows(path: Path) -> list[dict]:
    rows = []
    seen = set()
    with path.open(encoding="utf-8", newline="") as source:
        for line, row in enumerate(csv.reader(source), start=1):
            if len(row) < 4:
                raise ValueError(f"metadata.csv row {line} has fewer than four columns")
            book_id, title, source_date, book_url = (value.strip() for value in row[:4])
            if not book_id.isascii() or not book_id.isdigit():
                raise ValueError(f"metadata.csv row {line} has an invalid book identifier")
            if not title or not source_date or not book_url:
                raise ValueError(f"metadata.csv row {line} has an empty title, date, or source URL")
            if book_id in seen:
                raise ValueError(f"metadata.csv contains duplicate book identifier {book_id}")
            seen.add(book_id)
            year_match = re.search(r"\b(1[0-8]\d\d|19[01]\d)\b", source_date)
            rows.append({
                "id": book_id,
                "title": title,
                "source_date": source_date,
                "reported_year": int(year_match.group()) if year_match else None,
                "source_url": book_url,
            })
    return sorted(rows, key=lambda item: int(item["id"]))


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".part")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def inspect_text_object(path: Path) -> tuple[int, str]:
    decoder = codecs.getincrementaldecoder("utf-8")()
    byte_count = 0
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            byte_count += len(block)
            digest.update(block)
            if b"\0" in block:
                raise ValueError("text object contains NUL bytes")
            decoder.decode(block)
        decoder.decode(b"", final=True)
    if byte_count == 0:
        raise ValueError("text object is empty")
    return byte_count, digest.hexdigest()


def run_downloader(executable: Path, row: dict, raw_root: Path, retries: int,
                   previous: dict | None, refresh: bool = False) -> dict:
    if not refresh and previous and previous.get("status") == "downloaded":
        relative_path = previous.get("relative_path")
        expected_sha256 = previous.get("sha256")
        expected_bytes = previous.get("bytes")
        if isinstance(relative_path, str) and isinstance(expected_sha256, str):
            root = raw_root.resolve()
            cached_path = (root / relative_path).resolve()
            if cached_path.is_relative_to(root):
                try:
                    byte_count, observed_sha256 = inspect_text_object(cached_path)
                except (OSError, UnicodeError, ValueError):
                    pass
                else:
                    if observed_sha256 == expected_sha256 and (expected_bytes is None or byte_count == expected_bytes):
                        return {**previous, "download_status": "reused_local"}

    preferred = previous.get("split") if previous else None
    splits = ([preferred] if preferred in {"train", "validation", "test"} else [])
    splits.extend(split for split in ("train", "validation", "test") if split not in splits)
    probes = []
    for split in splits:
        url = f"{SOURCE_BASE}/{split}/{row['id']}.txt"
        destination = raw_root / split / f"{row['id']}.txt"
        completed = subprocess.run(
            [str(executable), "corpus", "download", "--url", url, "--output", str(destination),
             "--retries", str(retries)],
            capture_output=True, text=True, check=False,
        )
        if completed.returncode == 0:
            try:
                download = json.loads(completed.stdout)
            except json.JSONDecodeError as error:
                return {"status": "failed", "id": row["id"], "split": split,
                        "error": f"downloader returned invalid JSON: {error}", "probes": probes}
            try:
                byte_count, verified_sha256 = inspect_text_object(destination)
            except (OSError, UnicodeError, ValueError) as error:
                return {"status": "failed", "id": row["id"], "split": split,
                        "relative_path": destination.relative_to(raw_root).as_posix(),
                        "sha256": download.get("sha256"), "bytes": download.get("bytes"),
                        "generation": download.get("generation"), "etag": download.get("etag"),
                        "download_status": download.get("status"), "error": str(error), "probes": probes}
            if download.get("sha256") and download["sha256"] != verified_sha256:
                return {"status": "failed", "id": row["id"], "split": split,
                        "relative_path": destination.relative_to(raw_root).as_posix(),
                        "sha256": verified_sha256, "bytes": byte_count,
                        "generation": download.get("generation"), "etag": download.get("etag"),
                        "download_status": download.get("status"),
                        "error": "downloaded object SHA-256 does not match the verified file bytes", "probes": probes}
            return {
                "status": "downloaded", "id": row["id"], "split": split,
                "relative_path": destination.relative_to(raw_root).as_posix(),
                "sha256": download.get("sha256"), "bytes": byte_count,
                "generation": download.get("generation"), "etag": download.get("etag"),
                "download_status": download.get("status"), "probes": probes,
            }
        error = completed.stderr.strip() or completed.stdout.strip() or "downloader failed without a message"
        if "HTTP 404:" in error:
            probes.append({"split": split, "status": "not_found"})
            continue
        return {"status": "failed", "id": row["id"], "split": split,
                "error": error, "probes": probes}
    return {"status": "not_found", "id": row["id"], "probes": probes}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", type=Path, default=ROOT / "data/raw/pg19/metadata.csv")
    parser.add_argument("--raw-dir", type=Path, default=ROOT / "data/raw/pg19")
    parser.add_argument("--manifest", type=Path, default=ROOT / "data/manifests/pg19-full-ingestion.json")
    parser.add_argument("--limit", type=int, help="inspect or acquire only the first N metadata IDs")
    parser.add_argument("--ids", nargs="+", help="acquire only these metadata IDs while preserving the full manifest")
    parser.add_argument("--workers", type=int, default=4, help="parallel object workers (1–8)")
    parser.add_argument("--retries", type=int, default=3, help="Rust downloader retries per object (1–10)")
    parser.add_argument("--refresh", action="store_true",
                        help="re-fetch previously verified objects instead of reusing checksum-valid local files")
    args = parser.parse_args()
    if args.workers < 1 or args.workers > 8:
        parser.error("--workers must be between 1 and 8")
    if args.retries < 1 or args.retries > 10:
        parser.error("--retries must be between 1 and 10")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be at least one")

    executable = ROOT / "target/release/lexicon"
    cargo_home = ROOT / ".cache/cargo"
    subprocess.run(["cargo", "build", "--locked", "--release", "-p", "lexicon-atlas-tokenizer"],
                   cwd=ROOT, env={**os.environ, "CARGO_HOME": str(cargo_home)}, check=True)
    official_metadata_path = ROOT / "data/raw/pg19/metadata.csv"
    metadata_source = {"status": "local_file"}
    if args.metadata.resolve() == official_metadata_path.resolve() or not args.metadata.is_file():
        args.metadata.parent.mkdir(parents=True, exist_ok=True)
        result = subprocess.run(
            [str(executable), "corpus", "download", "--url", METADATA_URL,
             "--output", str(args.metadata), "--retries", str(args.retries)],
            capture_output=True, text=True, check=False,
        )
        if result.returncode:
            print(result.stderr.strip(), file=sys.stderr)
            return result.returncode
        try:
            metadata_source = json.loads(result.stdout)
        except json.JSONDecodeError as error:
            print(f"metadata downloader returned invalid JSON: {error}", file=sys.stderr)
            return 2
    metadata_sha256 = sha256_file(args.metadata)
    rows = parse_rows(args.metadata)
    if args.ids and args.limit is not None:
        parser.error("--ids and --limit cannot be used together")
    if args.ids:
        requested_ids = set(args.ids)
        selected_rows = [row for row in rows if row["id"] in requested_ids]
        missing_ids = requested_ids - {row["id"] for row in selected_rows}
        if missing_ids:
            parser.error(f"IDs are not present in metadata: {', '.join(sorted(missing_ids))}")
    else:
        selected_rows = rows[:args.limit] if args.limit is not None else rows
    run_profile = "full-raw-ingestion" if args.ids is None and args.limit is None else "bounded-ingestion"

    try:
        metadata_display_path = args.metadata.relative_to(ROOT).as_posix()
    except ValueError:
        metadata_display_path = str(args.metadata)
    manifest = {
        "schema_version": 1,
        "source": "google-deepmind/pg19",
        "profile": run_profile,
        "metadata": {"path": metadata_display_path, "sha256": metadata_sha256,
                     "source_revision": {key: metadata_source[key]
                                         for key in ("generation", "etag", "md5_verified", "status")
                                         if metadata_source.get(key) is not None},
                     "listed_identifier_count": len(rows)},
        "configuration": {"workers": args.workers, "retries": args.retries,
                          "limit": args.limit, "ids": sorted(set(args.ids or []), key=int),
                          "split_order": ["train", "validation", "test"]},
        "software": {"ingester": "scripts/ingest_pg19.py", "downloader": "lexicon-atlas-tokenizer 0.1.0"},
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "records": {},
    }
    if args.manifest.is_file():
        try:
            prior = json.loads(args.manifest.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise ValueError(f"cannot resume from manifest {args.manifest}: {error}") from error
        if prior.get("source") != manifest["source"] or prior.get("metadata", {}).get("sha256") != metadata_sha256:
            raise ValueError("existing ingestion manifest belongs to a different PG-19 metadata revision")
        manifest["records"] = prior.get("records", {})
        manifest["created_at"] = prior.get("created_at", prior.get("started_at"))

    # Each worker handles one book; only the coordinator writes the checkpoint.
    completed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {
            pool.submit(run_downloader, executable, row, args.raw_dir, args.retries,
                        manifest["records"].get(row["id"]), args.refresh): row
            for row in selected_rows
        }
        for future in concurrent.futures.as_completed(futures):
            row = futures[future]
            try:
                result = future.result()
            except Exception as error:  # checkpoint unexpected worker failures too
                result = {"status": "failed", "id": row["id"], "error": str(error)}
            result.update({key: row[key] for key in ("title", "source_date", "reported_year", "source_url")})
            result["observed_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            manifest["records"][row["id"]] = result
            completed += 1
            if completed % 25 == 0 or completed == len(futures):
                manifest["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                atomic_json(args.manifest, manifest)
                print(f"checked {completed:,}/{len(futures):,} metadata IDs", file=sys.stderr, flush=True)

    selected_ids = {row["id"] for row in selected_rows}
    summary_ids = {row["id"] for row in rows} if args.ids else selected_ids
    status_counts = {}
    hash_groups = defaultdict(list)
    for book_id in summary_ids:
        record = manifest["records"].get(book_id, {})
        status_counts[record.get("status", "unknown")] = status_counts.get(record.get("status", "unknown"), 0) + 1
        if record.get("status") == "downloaded" and isinstance(record.get("sha256"), str):
            hash_groups[record["sha256"]].append(book_id)
    exact_duplicate_groups = [
        {"sha256": digest, "book_ids": sorted(book_ids, key=int)}
        for digest, book_ids in sorted(hash_groups.items()) if len(book_ids) > 1
    ]
    all_ids_examined = len(manifest["records"]) >= len(rows) and all(book_id in manifest["records"] for book_id in (row["id"] for row in rows))
    downloaded_count = status_counts.get("downloaded", 0)
    manifest["summary"] = {
        "listed_identifier_count": len(rows),
        "checked_identifier_count": len(summary_ids) if args.ids else len(selected_rows),
        "downloaded_or_reused_count": downloaded_count,
        "not_found_in_any_split_count": status_counts.get("not_found", 0),
        "failed_count": status_counts.get("failed", 0),
        "all_metadata_ids_examined": all_ids_examined,
        "complete": all_ids_examined and downloaded_count == len(rows),
        "exact_duplicate_group_count": len(exact_duplicate_groups),
        "exact_duplicate_book_count": sum(len(group["book_ids"]) for group in exact_duplicate_groups),
        "status_counts": status_counts,
    }
    manifest["exact_duplicate_groups"] = exact_duplicate_groups
    manifest["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    atomic_json(args.manifest, manifest)
    print(json.dumps({"manifest": str(args.manifest), **manifest["summary"]}, indent=2))
    return 1 if manifest["summary"]["failed_count"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
