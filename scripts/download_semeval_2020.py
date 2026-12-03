#!/usr/bin/env python3
"""Fetch and verify the official SemEval-2020 Task 1 English test package."""
from __future__ import annotations

import concurrent.futures
import hashlib
import json
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
URL = "https://www2.ims.uni-stuttgart.de/data/sem-eval-ulscd/semeval2020_ulscd_eng.zip"
EXPECTED_SHA256 = "dd50d9a477dd05f6edc8594514ee2711dea9f9262302c93624474c24d476a88d"
DATA_ROOT = ROOT / "data/raw/semeval-2020-english"
ARCHIVE = DATA_ROOT / "semeval2020_ulscd_eng.zip"
EXTRACTED = DATA_ROOT / "semeval2020_ulscd_eng"
PARTS = 4


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def download_archive(destination: Path) -> None:
    request = urllib.request.Request(URL, method="HEAD")
    with urllib.request.urlopen(request, timeout=30) as response:
        total = int(response.headers["Content-Length"])
        etag = response.headers.get("ETag")
    chunk_size = (total + PARTS - 1) // PARTS
    with tempfile.TemporaryDirectory(prefix="semeval-2020-") as scratch_name:
        scratch = Path(scratch_name)

        def fetch(index: int) -> Path:
            start = index * chunk_size
            end = min(total, start + chunk_size) - 1
            request = urllib.request.Request(URL, headers={"Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(request, timeout=240) as response:
                data = response.read()
                actual_range = response.headers.get("Content-Range")
                actual_etag = response.headers.get("ETag")
            expected_range = f"bytes {start}-{end}/{total}"
            if len(data) != end - start + 1 or actual_range != expected_range:
                raise RuntimeError(f"Unexpected range response for part {index}: {actual_range!r}")
            if etag and actual_etag != etag:
                raise RuntimeError("The source archive changed during the ranged download")
            part = scratch / f"part-{index}"
            part.write_bytes(data)
            return part

        with concurrent.futures.ThreadPoolExecutor(max_workers=PARTS) as pool:
            downloaded = list(pool.map(fetch, range(PARTS)))
        with destination.open("wb") as output:
            for part in downloaded:
                output.write(part.read_bytes())


def verify_and_extract(archive: Path) -> None:
    digest = sha256(archive)
    if digest != EXPECTED_SHA256:
        raise ValueError(f"Archive SHA-256 mismatch: expected {EXPECTED_SHA256}, got {digest}")
    with zipfile.ZipFile(archive) as package:
        bad_member = package.testzip()
        if bad_member:
            raise ValueError(f"Corrupt archive member: {bad_member}")
        for name in package.namelist():
            member = PurePosixPath(name)
            if member.is_absolute() or ".." in member.parts or member.parts[0] != "semeval2020_ulscd_eng":
                raise ValueError(f"Unexpected archive path: {name}")
        package.extractall(DATA_ROOT)
    required = (
        "targets.txt", "truth/graded.txt", "truth/binary.txt",
        "corpus1/lemma/ccoha1.txt.gz", "corpus2/lemma/ccoha2.txt.gz",
    )
    missing = [name for name in required if not (EXTRACTED / name).is_file()]
    if missing:
        raise ValueError(f"Official package is missing required files: {', '.join(missing)}")
    manifest = {
        "dataset": "SemEval-2020 Task 1 English test data",
        "source_url": URL,
        "archive_sha256": digest,
        "downloaded_or_verified_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "access_terms": "Freely available for education, research, and other non-commercial purposes; kept local and not redistributed.",
    }
    manifest_path = ROOT / "data/manifests/semeval-2020-english-download.json"
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"archive": str(archive), "sha256": digest, "extracted_to": str(EXTRACTED), "manifest": str(manifest_path)}, indent=2))


def main() -> None:
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    if not ARCHIVE.is_file() or sha256(ARCHIVE) != EXPECTED_SHA256:
        with tempfile.NamedTemporaryFile(prefix="semeval-2020-", suffix=".zip", dir=DATA_ROOT, delete=False) as temporary:
            temporary_path = Path(temporary.name)
        try:
            download_archive(temporary_path)
            if sha256(temporary_path) != EXPECTED_SHA256:
                raise ValueError("Downloaded archive does not match the pinned official package SHA-256")
            temporary_path.replace(ARCHIVE)
        finally:
            temporary_path.unlink(missing_ok=True)
    verify_and_extract(ARCHIVE)


if __name__ == "__main__":
    main()
