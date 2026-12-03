#!/usr/bin/env python3
"""Download a deterministic, date-stratified PG-19 starter sample and build its lexical index.

Only official PG-19 metadata and objects are used. The script is resumable: raw text files
are immutable inputs and existing verified files are reused. Generated data stays untracked.
"""
from __future__ import annotations

import csv
import argparse
from array import array
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
from collections import Counter, defaultdict
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from temporal_periods import SUPPORTED_PERIOD_WIDTHS, period_label

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/pg19"
OUT = Path(os.environ.get("LEXICON_STARTER_OUT", ROOT / "data/processed/starter.json")).resolve()
CONCORDANCE_INDEX = Path(os.environ.get("LEXICON_CONCORDANCE_INDEX_OUT", ROOT / "data/indexes/concordance.json.gz")).resolve()
BIBLIOGRAPHIC_METADATA = RAW / "bibliographic-metadata.json"
BASE = "https://storage.googleapis.com/deepmind-gutenberg"
METADATA_URL = f"{BASE}/metadata.csv"
SAMPLE_PER_CENTURY = 5
MAX_PASSAGES_PER_WORD = 4
PASSAGE_LIMIT = 260
TOKEN_COUNT_CACHE_SCHEMA = 1
TOKEN_COUNT_PIPELINE = "pg19-gutenberg-cleaning+rust-nfc-casefold-tokenizer-v1"
WORD_RE = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)?(?:-[^\W\d_]+)*", re.UNICODE)
CONCORDANCE_WORD_RE = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*(?:-[^\W\d_]+)*", re.UNICODE)
CONCORDANCE_SENTENCE_RE = re.compile(r"[^.!?]+(?:[.!?]+['\"’”)]*|$)")
PLACEHOLDER_RE = re.compile(r"<[^>]*(?:offensive|discriminatory|censored|placeholder)[^>]*>", re.I)


def record_download(destination: Path, url: str, record: dict, manifest_path: Path | None = None) -> None:
    manifest_path = manifest_path or ROOT / "data/manifests/pg19-downloads.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            raise ValueError(f"invalid download manifest at {manifest_path}: {error}") from error
    else:
        manifest = {"schema_version": 1, "source": "google-deepmind/pg19", "objects": {}}
    relative_path = destination.relative_to(ROOT).as_posix()
    observed = {
        **record,
        "url": url,
        "path": relative_path,
        "observed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    manifest.setdefault("objects", {})[relative_path] = observed
    manifest.setdefault("attempt_history", []).append(observed)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = manifest_path.with_suffix(".json.part")
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(manifest_path)


def fetch(url: str, destination: Path, retries: int = 4) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [str(ROOT / "target/release/lexicon"), "corpus", "download", "--url", url,
         "--output", str(destination), "--retries", str(retries)],
        text=True, capture_output=True,
    )
    if result.returncode == 0:
        record_download(destination, url, json.loads(result.stdout))
        return
    if "HTTP 404:" in result.stderr:
        record_download(destination, url, {"status": "not_found", "error": result.stderr.strip()})
        raise urllib.error.HTTPError(url, 404, "Not Found", None, None)
    record_download(destination, url, {"status": "failed", "error": result.stderr.strip(), "attempts": retries})
    raise RuntimeError(result.stderr.strip() or f"Rust download failed for {url}")


def parse_year(value: str) -> int | None:
    match = re.search(r"\b(1[0-8]\d\d|19[01]\d)\b", value or "")
    return int(match.group(1)) if match else None


def clean_source_text(text: str) -> str:
    return clean_source_text_with_offset(text)[0]


def clean_source_text_with_offset(text: str) -> tuple[str, int]:
    """Strip Gutenberg framing while preserving character positions in the source text."""
    start_match = re.search(r"\*\*\* start of", text, re.IGNORECASE)
    if start_match:
        newline = text.find("\n", start_match.start())
        if newline >= 0:
            text = text[newline + 1:]
            source_start = newline + 1
        else:
            source_start = 0
    else:
        source_start = 0
    end_match = re.search(r"\*\*\* end of", text, re.IGNORECASE)
    if end_match:
        text = text[:end_match.start()]
    # Keep replacement length stable so character positions still map to source bytes.
    return PLACEHOLDER_RE.sub(lambda match: " " * len(match.group()), text), source_start


def sentences(text: str):
    for paragraph in text.splitlines():
        for match in re.finditer(r"[^.!?]+(?:[.!?]+['\"’”)]*|$)", paragraph):
            value = re.sub(r"\s+", " ", match.group()).strip()
            if value:
                yield value


def sentence_spans(text: str):
    """Yield normalized sentence text and half-open character offsets in cleaned text."""
    cursor = 0
    for line in text.splitlines(keepends=True):
        line_text = line.rstrip("\r\n")
        for match in re.finditer(r"[^.!?]+(?:[.!?]+['\"’”)]*|$)", line_text):
            raw_sentence = match.group()
            sentence = re.sub(r"\s+", " ", raw_sentence).strip()
            if len(sentence) >= 45:
                leading = len(raw_sentence) - len(raw_sentence.lstrip())
                start = cursor + match.start() + leading
                yield sentence, start, cursor + match.start() + len(raw_sentence.rstrip())
        cursor += len(line)


def concordance_sentence_spans(text: str):
    """Yield every non-empty sentence span using the API's sentence boundaries."""
    cursor = 0
    for line in text.splitlines(keepends=True):
        line_text = line.rstrip("\r\n")
        for match in CONCORDANCE_SENTENCE_RE.finditer(line_text):
            raw = match.group()
            sentence = raw.strip()
            if sentence:
                leading = len(raw) - len(raw.lstrip())
                start = cursor + match.start() + leading
                yield sentence, start, cursor + match.start() + len(raw.rstrip())
        cursor += len(line)


def build_concordance_index(books: list[dict], raw_root: Path) -> dict:
    """Build a deterministic sentence catalog and token-to-sentence postings."""
    passages = []
    for book in sorted(books, key=lambda item: (item["year"], item["id"])):
        source_text = (raw_root / book["split"] / f'{book["id"]}.txt').read_bytes().decode("utf-8", errors="replace")
        cleaned, source_start = clean_source_text_with_offset(source_text)
        byte_offsets = source_byte_offsets(source_text)
        for sentence, start_char, end_char in concordance_sentence_spans(cleaned):
            start_byte = byte_offsets[source_start + start_char]
            end_byte = byte_offsets[source_start + end_char]
            passages.append({"passage_id": f'pg19:{book["id"]}:{start_byte}-{end_byte}',
                             "book_id": book["id"], "title": book["title"], "year": book["year"],
                             "text": sentence, "original_start_byte": start_byte, "original_end_byte": end_byte})
    postings: dict[str, list[int]] = defaultdict(list)
    for index, passage in enumerate(passages):
        token_keys = set()
        for match in CONCORDANCE_WORD_RE.finditer(passage["text"]):
            lowered = match.group().lower()
            token_keys.add(lowered)
            # Go and JavaScript lowercase U+0130 differently from Python; this alias
            # keeps candidate retrieval complete while the source-text regex decides matches.
            token_keys.add(lowered.replace("\u0307", ""))
        for token in sorted(token_keys):
            postings[token].append(index)
    return {"passages": passages, "tokens": dict(sorted(postings.items()))}


def source_byte_offsets(text: str) -> array:
    """Map every decoded-text character boundary to a UTF-8 source byte offset."""
    offsets = array("Q", [0])
    total = 0
    for character in text:
        total += len(character.encode("utf-8"))
        offsets.append(total)
    return offsets


def ngrams(tokens: list[str], upper: int = 3) -> list[str]:
    return [" ".join(tokens[index:index + size]) for size in range(2, upper + 1) for index in range(len(tokens) - size + 1)]


def tokenize(text: str) -> list[str]:
    analysis_text = unicodedata.normalize("NFC", PLACEHOLDER_RE.sub(" ", text))
    return [match.group().casefold() for match in WORD_RE.finditer(analysis_text)]


def moving_average_type_token_ratio(tokens: list[str], window: int = 1000,
                                    stride: int = 100) -> float | None:
    """Mean TTR over length-matched windows, including the final full window."""
    if not tokens:
        return None
    if len(tokens) < window:
        return len(set(tokens)) / len(tokens)
    counts = Counter(tokens[:window])
    ratios = [len(counts) / window]
    start = 0
    final_start = len(tokens) - window
    while start < final_start:
        next_start = min(start + stride, final_start)
        for index in range(start, next_start):
            token = tokens[index]
            counts[token] -= 1
            if counts[token] == 0:
                del counts[token]
        for index in range(start + window, next_start + window):
            counts[tokens[index]] += 1
        ratios.append(len(counts) / window)
        start = next_start
    return sum(ratios) / len(ratios)


def rust_count_documents(texts: list[str], executable: Path) -> list[Counter[str]]:
    request = json.dumps(texts, ensure_ascii=False)
    result = subprocess.run([str(executable), "text", "count", "--batch"], input=request, text=True,
                            capture_output=True, check=True)
    reports = json.loads(result.stdout)
    if not isinstance(reports, list) or len(reports) != len(texts):
        raise ValueError("Rust counter returned an invalid document list")
    counters = []
    for report in reports:
        if not isinstance(report, dict) or not isinstance(report.get("counts"), dict):
            raise ValueError("Rust counter returned an invalid token count map")
        counts = report["counts"]
        if not all(isinstance(term, str) and isinstance(count, int) and count > 0 for term, count in counts.items()):
            raise ValueError("Rust counter returned an invalid token count")
        if report.get("token_count") != sum(counts.values()):
            raise ValueError("Rust counter returned inconsistent token totals")
        counters.append(Counter(counts))
    return counters


def cached_rust_counts(source_documents: list[tuple[dict, Path, bytes, str]], executable: Path,
                       cache_dir: Path | None = None) -> tuple[list[Counter[str]], int]:
    """Reuse validated per-book token counts when source bytes and pipeline match."""
    cache_dir = cache_dir or ROOT / "data/intermediate/pg19-token-counts"
    cache_dir.mkdir(parents=True, exist_ok=True)
    results: list[Counter[str] | None] = [None] * len(source_documents)
    missing_indices = []
    for index, (item, _source, raw_bytes, _text) in enumerate(source_documents):
        source_sha256 = hashlib.sha256(raw_bytes).hexdigest()
        cache_path = cache_dir / f"{item['id']}.json"
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            counts = cached["counts"]
            if (cached.get("schema_version") == TOKEN_COUNT_CACHE_SCHEMA
                    and cached.get("pipeline") == TOKEN_COUNT_PIPELINE
                    and cached.get("source_sha256") == source_sha256
                    and isinstance(counts, dict)
                    and all(isinstance(term, str) and isinstance(count, int) and count > 0
                            for term, count in counts.items())
                    and cached.get("token_count") == sum(counts.values())):
                results[index] = Counter(counts)
                continue
        except (OSError, UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError):
            pass
        missing_indices.append(index)

    if missing_indices:
        computed = rust_count_documents([source_documents[index][3] for index in missing_indices], executable)
        for index, counts in zip(missing_indices, computed, strict=True):
            item, _source, raw_bytes, _text = source_documents[index]
            cache_path = cache_dir / f"{item['id']}.json"
            entry = {
                "schema_version": TOKEN_COUNT_CACHE_SCHEMA,
                "pipeline": TOKEN_COUNT_PIPELINE,
                "source_sha256": hashlib.sha256(raw_bytes).hexdigest(),
                "token_count": sum(counts.values()),
                "counts": counts,
            }
            temporary = cache_path.with_suffix(".json.part")
            temporary.write_text(json.dumps(entry, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            temporary.replace(cache_path)
            results[index] = counts
    return [counts for counts in results if counts is not None], len(missing_indices)


def per_million(count: int, eligible_tokens: int) -> float | None:
    return count / eligible_tokens * 1_000_000 if eligible_tokens > 0 else None


def percentile(sorted_values: list[float], probability: float) -> float:
    position = (len(sorted_values) - 1) * probability
    lower = int(position)
    upper = min(lower + 1, len(sorted_values) - 1)
    weight = position - lower
    return sorted_values[lower] * (1 - weight) + sorted_values[upper] * weight


def book_frequency_statistics(word: str, books: list[dict], document_counts: list[Counter], period: str,
                              bootstrap_replicates: int = 2000, period_width_years: int = 100) -> dict:
    observations = [(document_counts[index].get(word, 0), book["tokens"]) for index, book in enumerate(books)
                    if period_label(book["year"], period_width_years) == period and book["tokens"] > 0]
    rates = [count / tokens * 1_000_000 for count, tokens in observations]
    document_count = len(observations)
    result = {"books_sampled": document_count, "book_balanced_per_million": sum(rates) / document_count if document_count else None,
              "bootstrap_95_low": None, "bootstrap_95_high": None}
    if document_count < 5:
        result["uncertainty_status"] = f"withheld: document bootstrap requires at least 5 books; n={document_count}"
        return result
    seed_bytes = hashlib.sha256(f"lexicon-atlas-document-bootstrap-v1:{period}:{word}".encode()).digest()[:4]
    state = int.from_bytes(seed_bytes, "big") or 0x6D2B79F5

    def next_index() -> int:
        nonlocal state
        state ^= (state << 13) & 0xFFFFFFFF
        state ^= state >> 17
        state ^= (state << 5) & 0xFFFFFFFF
        state &= 0xFFFFFFFF
        return state % document_count

    bootstrap_rates = []
    for _ in range(bootstrap_replicates):
        sample = [observations[next_index()] for _ in range(document_count)]
        total_count = sum(count for count, _ in sample)
        total_tokens = sum(tokens for _, tokens in sample)
        if total_tokens:
            bootstrap_rates.append(total_count / total_tokens * 1_000_000)
    bootstrap_rates.sort()
    result["bootstrap_95_low"] = percentile(bootstrap_rates, 0.025)
    result["bootstrap_95_high"] = percentile(bootstrap_rates, 0.975)
    result["uncertainty_status"] = f"document bootstrap percentile interval ({bootstrap_replicates} replicates; seed fixed by word and period)"
    return result


def excerpt(sentence: str, term: str) -> str:
    if len(sentence) <= PASSAGE_LIMIT:
        return sentence
    center = sentence.casefold().find(term.casefold())
    start = max(0, center - PASSAGE_LIMIT // 2)
    end = min(len(sentence), start + PASSAGE_LIMIT)
    if start:
        next_space = sentence.find(" ", start)
        start = next_space + 1 if next_space >= 0 else start
    if end < len(sentence):
        previous_space = sentence.rfind(" ", start, end)
        end = previous_space if previous_space > start else end
    return ("…" if start else "") + sentence[start:end] + ("…" if end < len(sentence) else "")


def dataset_fingerprint(metadata_sha256: str, sample_per_century: int, books: list[dict]) -> str:
    """Fingerprint the metadata, sampling rule, token pipeline, and exact selected texts."""
    payload = {
        "source": "google-deepmind/pg19",
        "metadata_sha256": metadata_sha256,
        "sample_per_century": sample_per_century,
        "token_count_pipeline": TOKEN_COUNT_PIPELINE,
        "books": sorted(
            ({key: book[key] for key in ("id", "year", "split", "sha256")} for book in books),
            key=lambda book: (book["year"], book["id"]),
        ),
    }
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def main(sample_per_century: int = SAMPLE_PER_CENTURY, frequency_period_width_years: int = 100,
         year_from: int | None = None, year_to: int | None = None) -> None:
    if sample_per_century < 1:
        raise ValueError("sample-per-century must be at least one")
    if frequency_period_width_years not in SUPPORTED_PERIOD_WIDTHS:
        raise ValueError(f"frequency period width must be one of {SUPPORTED_PERIOD_WIDTHS}")
    if (year_from is not None and year_from < 1) or (year_to is not None and year_to < 1):
        raise ValueError("date-range years must be positive")
    if year_from is not None and year_to is not None and year_from > year_to:
        raise ValueError("year-from must not exceed year-to")
    cargo_home = ROOT / ".cache/cargo"
    cargo_env = {**os.environ, "CARGO_HOME": str(cargo_home)}
    subprocess.run(["cargo", "build", "--locked", "--release", "-p", "lexicon-atlas-tokenizer"],
                   cwd=ROOT, env=cargo_env, check=True)
    rust_lexer = ROOT / "target/release/lexicon"
    metadata_path = RAW / "metadata.csv"
    fetch(METADATA_URL, metadata_path)
    enrichment_command = [sys.executable, str(ROOT / "scripts/enrich_pg19_metadata.py"),
                          "--metadata", str(metadata_path)]
    enrichment = subprocess.run(enrichment_command, cwd=ROOT, text=True, capture_output=True)
    if enrichment.returncode != 0:
        print("Project Gutenberg bibliographic enrichment is unavailable; building with source metadata only.",
              file=sys.stderr)
        if enrichment.stderr.strip():
            print(enrichment.stderr.strip(), file=sys.stderr)
    rows = []
    with metadata_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.reader(handle):
            if len(row) >= 4:
                book_id, title, raw_year, link = row[:4]
                year = parse_year(raw_year)
                if book_id.isdigit() and year and (year_from is None or year >= year_from) and (year_to is None or year <= year_to):
                    rows.append({"id": book_id, "title": title, "year": year, "book_link": link})

    bibliographic = None
    if BIBLIOGRAPHIC_METADATA.exists():
        bibliographic = json.loads(BIBLIOGRAPHIC_METADATA.read_text(encoding="utf-8"))
        if bibliographic.get("schema_version") != 1 or not bibliographic.get("catalog_sha256"):
            raise ValueError("invalid Project Gutenberg bibliographic metadata artifact")
    bibliographic_by_id = {record["id"]: record for record in (bibliographic or {}).get("records", [])}
    if len(bibliographic_by_id) != len((bibliographic or {}).get("records", [])):
        raise ValueError("bibliographic metadata contains duplicate PG-19 identifiers")

    # Choose evenly from publication-century bins, preserving the official train split.
    bins: dict[int, list[dict]] = defaultdict(list)
    for row in rows:
        bins[(row["year"] // 100) * 100].append(row)
    chosen = []
    for century, candidates in sorted(bins.items()):
        candidates.sort(key=lambda item: hashlib.sha256(f"lexicon-atlas-pg19-v1:{item['id']}".encode()).hexdigest())
        accepted = 0
        for candidate in candidates:
            for split in ("train", "validation", "test"):
                try:
                    probe = RAW / split / f"{candidate['id']}.txt"
                    fetch(f"{BASE}/{split}/{candidate['id']}.txt", probe, retries=1)
                    chosen.append({**candidate, "split": split, "path": probe})
                    accepted += 1
                    break
                except urllib.error.HTTPError as error:
                    if error.code != 404:
                        raise
            if accepted >= sample_per_century:
                break

    if not chosen:
        raise ValueError("no source books were available in the requested date range")

    source_documents = []
    for item in chosen:
        source = item["path"]
        raw_bytes = source.read_bytes()
        text = clean_source_text(raw_bytes.decode("utf-8", errors="replace"))
        source_documents.append((item, source, raw_bytes, text))
    document_word_counts, token_count_cache_misses = cached_rust_counts(source_documents, rust_lexer)
    books, source_files, totals, frequencies, document_frequencies, passages = [], [], Counter(), defaultdict(Counter), defaultdict(Counter), defaultdict(list)
    for (item, source, raw_bytes, text), token_counts in zip(source_documents, document_word_counts, strict=True):
        frequency_period = period_label(item["year"], frequency_period_width_years)
        token_total = sum(token_counts.values())
        totals[frequency_period] += token_total
        phrases = [phrase for sentence in sentences(text) for phrase in ngrams(tokenize(sentence))]
        terms = token_counts + Counter(phrases)
        frequencies[frequency_period].update(terms)
        document_frequencies[frequency_period].update(terms.keys())
        catalog_record = bibliographic_by_id.get(item["id"], {})
        lexical_tokens = tokenize(text)
        books.append({"id": item["id"], "title": item["title"], "year": item["year"], "split": item["split"], "source_url": item["book_link"], "sha256": hashlib.sha256(raw_bytes).hexdigest(), "tokens": token_total,
                      "gutenberg_title": catalog_record.get("gutenberg_title"),
                      "gutenberg_issued": catalog_record.get("gutenberg_issued"),
                      "authors": catalog_record.get("author_entries", []),
                      "languages": catalog_record.get("languages", []),
                      "subjects": catalog_record.get("subjects", []),
                      "library_of_congress_classes": catalog_record.get("library_of_congress_classes", []),
                      "bookshelves": catalog_record.get("bookshelves", []),
                      "mattr_1000": moving_average_type_token_ratio(lexical_tokens)})
        source_files.append((item, source))

    eligible = sorted(totals)
    words = sorted(term for term in set().union(*(set(frequencies[period]) for period in eligible))
                   if " " not in term or sum(frequencies[period][term] for period in eligible) >= 5)
    indexed_terms = {term for term in words if " " not in term and sum(frequencies[period][term] for period in eligible) >= 2}
    for item, source in source_files:
        source_text = source.read_bytes().decode("utf-8", errors="replace")
        text, source_char_start = clean_source_text_with_offset(source_text)
        byte_offsets = source_byte_offsets(source_text)
        seen_here = set()
        period = period_label(item["year"], frequency_period_width_years)
        for sentence, start_char, end_char in sentence_spans(text):
            sentence_tokens = tokenize(sentence)
            sentence_terms = set(sentence_tokens) & indexed_terms
            for token in sentence_terms:
                if token not in seen_here and len(passages[token]) < MAX_PASSAGES_PER_WORD:
                    source_start_byte = byte_offsets[source_char_start + start_char]
                    source_end_byte = byte_offsets[source_char_start + end_char]
                    passages[token].append({"passage_id": f"pg19:{item['id']}:{source_start_byte}-{source_end_byte}",
                                            "book_id": item["id"], "title": item["title"], "year": item["year"],
                                            "text": excerpt(sentence, token), "original_start_byte": source_start_byte,
                                            "original_end_byte": source_end_byte})
            seen_here.update(sentence_terms)

    analyses = {}
    for word in words:
        counts_by_period = {}
        for period in eligible:
            count = frequencies[period][word]
            if count:
                counts_by_period[period] = {"count": count, "books_containing": document_frequencies[period][word]}
        analyses[word] = {"counts": counts_by_period, "passages": passages.get(word, [])}

    OUT.parent.mkdir(parents=True, exist_ok=True)
    document_counts = {word: [counts.get(word, 0) for counts in document_word_counts] for word in words if " " not in word}
    concordance_index = build_concordance_index(books, RAW)
    metadata_sha256 = hashlib.sha256(metadata_path.read_bytes()).hexdigest()
    bibliographic_metadata_sha256 = (bibliographic or {}).get("catalog_sha256")
    fingerprint = dataset_fingerprint(metadata_sha256, sample_per_century, books)
    payload = {
        "dataset": {"name": "PG-19", "profile": "real-data-starter", "source": "google-deepmind/pg19", "revision": "Official public-bucket objects verified against GCS ETags; SHA-256 recorded per downloaded book", "metadata_sha256": metadata_sha256, "bibliographic_metadata_sha256": bibliographic_metadata_sha256, "bibliographic_metadata_source": (bibliographic or {}).get("source_url"), "dataset_fingerprint": fingerprint, "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "sample_rule": f"Deterministic SHA-256 selection of up to {sample_per_century} eligible books per publication century, across official splits", "frequency_period_width_years": frequency_period_width_years, "requested_year_range": {"from": year_from, "to": year_to}, "observed_date_range": {"from": min(book["year"] for book in books), "to": max(book["year"] for book in books)}, "processing": {"token_count_pipeline": TOKEN_COUNT_PIPELINE, "token_count_cache_schema": TOKEN_COUNT_CACHE_SCHEMA, "concordance_index": "sentence-token-postings-v1 at data/indexes/concordance.json.gz", "source_offsets": "Half-open UTF-8 byte offsets into the original downloaded object, including Gutenberg framing.", "passage_id": "pg19:{book_id}:{start_byte}-{end_byte}", "software": {"tokenizer_crate": "lexicon-atlas-tokenizer 0.1.0", "builder": "scripts/build_starter.py"}}, "date_note": "PG-19 publication years are source-reported; Project Gutenberg catalog issue dates identify ebook release dates and are not original print dates. The selected books are a convenience sample, not a representative language sample.", "book_count": len(books), "token_count": sum(totals.values()), "books": books},
        "periods": [{"period": p, "tokens": totals[p], "books": sum(1 for b in books if period_label(b["year"], frequency_period_width_years) == p)} for p in eligible],
        "analyses": analyses,
        "document_counts": document_counts,
    }
    concordance_index_payload = {"schema_version": 1, "dataset_fingerprint": fingerprint, **concordance_index}
    CONCORDANCE_INDEX.parent.mkdir(parents=True, exist_ok=True)
    temporary_index = CONCORDANCE_INDEX.with_name(CONCORDANCE_INDEX.name + ".part")
    with temporary_index.open("wb") as raw_index, gzip.GzipFile(filename="", mode="wb", fileobj=raw_index, mtime=0) as compressed:
        compressed.write(json.dumps(concordance_index_payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    temporary_index.replace(CONCORDANCE_INDEX)
    temporary_starter = OUT.with_suffix(".json.part")
    temporary_starter.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary_starter.replace(OUT)
    manifest_path = ROOT / "data/manifests/pg19-ingestion.json"
    subprocess.run([str(rust_lexer), "corpus", "validate", "--root", str(RAW), "--manifest", str(manifest_path)], check=True)
    subprocess.run([str(rust_lexer), "artifacts", "validate", "--path", str(OUT)], check=True)
    print(json.dumps({"output": str(OUT), "books": len(books), "tokens": payload["dataset"]["token_count"], "document_count_terms": len(document_counts), "token_count_cache_misses": token_count_cache_misses, "periods": payload["periods"]}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample-per-century", type=int, default=SAMPLE_PER_CENTURY,
                        help="maximum books to select for each publication century (default: %(default)s)")
    parser.add_argument("--period-width-years", type=int, choices=SUPPORTED_PERIOD_WIDTHS, default=100,
                        help="frequency period width in calendar years, independent of embedding periods")
    parser.add_argument("--year-from", type=int, help="include books published on or after this year")
    parser.add_argument("--year-to", type=int, help="include books published on or before this year")
    args = parser.parse_args()
    main(args.sample_per_century, args.period_width_years, args.year_from, args.year_to)
